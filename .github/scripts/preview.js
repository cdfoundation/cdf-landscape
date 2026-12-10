'use strict'

// Builds and posts the landscape preview comment on a pull request.
//
// Called from the Preview workflow (.github/workflows/preview.yml) through
// actions/github-script, which provides `github`, `context` and `core`. The
// pure functions are exported for the unit tests in preview.test.js.

// Hidden marker that identifies the preview comment on later runs.
const MARKER = '<!-- landscape-preview -->'

// At most this many linked settings pull requests are checked.
const MAX_LINKED_PULLS = 5

// Port of landscape2's normalize_name (crates/core/src/util.rs). Letters,
// numbers and `+` are kept, lowercased one character at a time; any other
// character (spaces and hyphens included) becomes a hyphen. Consecutive
// hyphens are collapsed and a trailing one is removed. The landscape web app
// selects a group by this normalized name in the `group` query parameter.
function normalizeName (value) {
  let normalized = ''
  for (const c of value) {
    if (c !== ' ' && c !== '-' && /^[\p{L}\p{N}+]$/u.test(c)) {
      normalized += c.toLowerCase()
    } else if (!normalized.endsWith('-')) {
      normalized += '-'
    }
  }
  return normalized.endsWith('-') ? normalized.slice(0, -1) : normalized
}

// Returns the names of the groups in a landscape2 settings file, in order.
//
// This reads only the layout landscape2 settings files use for groups: a
// top-level `groups:` key followed by a block list whose items start with
// `- name: <name>`. Only items at the indentation of the list's first item
// count, so nested lists are skipped. The section ends at the next line that
// starts at column zero. Names may be unquoted or wrapped in single or double
// quotes.
function parseGroupNames (settingsText) {
  const names = []
  let inGroups = false
  let listIndent
  for (const line of settingsText.split(/\r?\n/)) {
    if (/^groups:\s*(#.*)?$/.test(line)) {
      inGroups = true
      continue
    }
    if (!inGroups) continue
    if (/^\S/.test(line)) break
    const item = line.match(/^(\s+)-\s/)
    if (!item) continue
    listIndent ??= item[1].length
    if (item[1].length !== listIndent) continue
    const match = line.match(/^\s+-\s+name:\s*(.*?)\s*$/)
    if (match) names.push(unquote(match[1]))
  }
  return names
}

// Returns a YAML scalar's text: the text between quotes, or for an unquoted
// scalar the text before an inline comment. Escapes are not interpreted.
function unquote (value) {
  const quoted = value.match(/^(["'])(.*)\1\s*(#.*)?$/)
  if (quoted) return quoted[2]
  return value.replace(/\s+#.*$/, '')
}

// Returns the numbers of the pull requests in `settingsRepo` that `body`
// links to, without duplicates, in the order they first appear.
function findLinkedPulls (body, settingsRepo) {
  const escaped = settingsRepo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = new RegExp(`https://github\\.com/${escaped}/pull/(\\d+)`, 'g')
  const numbers = [...(body ?? '').matchAll(pattern)].map(m => Number(m[1]))
  return [...new Set(numbers)]
}

function rawUrl (repo, sha, path) {
  return `https://raw.githubusercontent.com/${repo}/${sha}/${path}`
}

// Returns the preview URL. `settings` ({ repo, sha }) and `group` are
// optional.
function previewUrl ({ landscapeUrl, repo, sha, dataFile, logosPath, settings, settingsFile, group }) {
  let url = `${landscapeUrl}/?overlay-data=${rawUrl(repo, sha, dataFile)}` +
    `&overlay-logos=${rawUrl(repo, sha, logosPath)}`
  if (settings) {
    url += `&overlay-settings=${rawUrl(settings.repo, settings.sha, settingsFile)}`
  }
  if (group) url += `&group=${encodeURIComponent(group)}`
  return url
}

// Returns the comment text. `url` is the preview link; `groups` ({ name,
// url }) are the groups the settings change adds, and `url` opens the first
// of them.
function commentBody ({ sha, url, settings, settingsRepo, settingsFile, groups, ignored }) {
  const short = value => value.substring(0, 7)
  const lines = [MARKER]
  if (settings) {
    lines.push(
      `**This pull request depends on ${settings.ref}**, which changes \`${settingsFile}\`. The landscape looks like this preview only when both are merged.`,
      '',
      `### [Preview the changes](${url})`,
      '',
    )
    if (groups.length > 0) {
      let text = `The link opens the ${groups[0].name} group, which ${settings.ref} adds.`
      if (groups.length > 1) {
        text += ` It also adds: ${groups.slice(1).map(g => `[${g.name}](${g.url})`).join(', ')}.`
      }
      lines.push(text, '')
    }
    lines.push(`The preview uses this pull request at commit ${short(sha)} and ${settings.ref} at commit ${short(settings.sha)}. It is updated on every push to this pull request. To pick up a newer commit of ${settings.ref}, edit this description or push again.`)
  } else {
    lines.push(
      `### [Preview the changes](${url})`,
      '',
      `The preview uses this pull request at commit ${short(sha)} and the settings of the deployed landscape. It is updated on every push to this pull request.`,
      '',
      `If this pull request needs a change to \`${settingsFile}\` in ${settingsRepo}, for example to add a group, link that pull request in this description and the preview will include it.`,
    )
  }
  if (ignored.length > 0) {
    lines.push('', 'Links to settings pull requests that were not used:', '', ...ignored.map(reason => `- ${reason}.`))
  }
  lines.push('', '> [!NOTE]', '> The preview is experimental and may not work as expected in some cases. Please report any issues you find.')
  return lines.join('\n')
}

// Checks the linked settings pull requests. Returns the settings to use
// ({ ref, repo, sha } or undefined) and the reasons links were ignored.
async function resolveSettings ({ github, settingsRepo, settingsFile, numbers }) {
  const [owner, repo] = settingsRepo.split('/')
  const usable = []
  const ignored = []
  for (const number of numbers.slice(0, MAX_LINKED_PULLS)) {
    const ref = `${settingsRepo}#${number}`
    try {
      const { data: pull } = await github.rest.pulls.get({ owner, repo, pull_number: number })
      if (pull.state !== 'open') {
        ignored.push(`${ref} is not open`)
        continue
      }
      if (!pull.head.repo) {
        ignored.push(`${ref} has no head repository`)
        continue
      }
      const files = await github.paginate(github.rest.pulls.listFiles, { owner, repo, pull_number: number })
      if (!files.some(f => f.filename === settingsFile)) {
        ignored.push(`${ref} does not change ${settingsFile}`)
        continue
      }
      usable.push({ ref, repo: pull.head.repo.full_name, sha: pull.head.sha })
    } catch (error) {
      ignored.push(`${ref} could not be read (${error.status ?? error.message})`)
    }
  }
  if (numbers.length > MAX_LINKED_PULLS) {
    ignored.push(`only the first ${MAX_LINKED_PULLS} linked ${settingsRepo} pull requests were checked`)
  }
  if (usable.length > 1) {
    ignored.push(`${usable.map(u => u.ref).join(', ')} all change ${settingsFile}; link only one to use its settings`)
    return { settings: undefined, ignored }
  }
  return { settings: usable[0], ignored }
}

async function fileText ({ github, owner, repo, path, ref }) {
  const { data } = await github.rest.repos.getContent({ owner, repo, path, ref })
  return Buffer.from(data.content, data.encoding).toString('utf8')
}

// Returns the groups in the settings pull request's file that are not in the
// file on the settings repository's default branch, as { name, normalized }.
async function newGroups ({ github, settingsRepo, settingsFile, settings }) {
  const [owner, repo] = settingsRepo.split('/')
  const [headOwner, headRepo] = settings.repo.split('/')
  const deployed = await fileText({ github, owner, repo, path: settingsFile })
  const proposed = await fileText({ github, owner: headOwner, repo: headRepo, path: settingsFile, ref: settings.sha })
  const deployedNames = new Set(parseGroupNames(deployed).map(normalizeName))
  return parseGroupNames(proposed)
    .map(name => ({ name, normalized: normalizeName(name) }))
    .filter(g => !deployedNames.has(g.normalized))
}

// Entry point for the Preview workflow. `env` holds the workflow step's
// environment variables.
async function run ({ github, context, core, env }) {
  const { LANDSCAPE_URL, DATA_FILE, LOGOS_PATH, SETTINGS_REPO, SETTINGS_FILE, OWNER, REPO, BRANCH, SHA } = env

  // Find the open pull request whose head is this repository, branch and
  // commit. If the branch has moved on since the trigger ran, there is no
  // match, and the run for the newer commit posts the link.
  const pulls = await github.paginate(github.rest.pulls.list, {
    owner: context.repo.owner,
    repo: context.repo.repo,
    state: 'open',
    head: `${OWNER}:${BRANCH}`,
  })
  const pr = pulls.find(p => p.head.sha === SHA && p.head.repo?.full_name === `${OWNER}/${REPO}`)
  if (!pr) {
    core.info(`No open pull request with head ${OWNER}/${REPO}@${SHA}; nothing to do.`)
    return
  }

  // Only the pull request numbers are taken from the description; the
  // settings URL comes from the linked pull request, read through the API.
  const { settings, ignored } = await resolveSettings({
    github,
    settingsRepo: SETTINGS_REPO,
    settingsFile: SETTINGS_FILE,
    numbers: findLinkedPulls(pr.body, SETTINGS_REPO),
  })

  const urlArgs = {
    landscapeUrl: LANDSCAPE_URL,
    repo: `${OWNER}/${REPO}`,
    sha: SHA,
    dataFile: DATA_FILE,
    logosPath: LOGOS_PATH,
    settings,
    settingsFile: SETTINGS_FILE,
  }
  let groups = []
  if (settings) {
    try {
      groups = (await newGroups({ github, settingsRepo: SETTINGS_REPO, settingsFile: SETTINGS_FILE, settings }))
        .map(g => ({ name: g.name, url: previewUrl({ ...urlArgs, group: g.normalized }) }))
    } catch (error) {
      core.warning(`Could not compare the groups in ${SETTINGS_FILE}: ${error.message}`)
    }
  }

  // The preview link opens the first group the settings change adds, if
  // any, so the new categories are visible without switching group.
  const body = commentBody({
    sha: SHA,
    url: groups[0]?.url ?? previewUrl(urlArgs),
    settings,
    settingsRepo: SETTINGS_REPO,
    settingsFile: SETTINGS_FILE,
    groups,
    ignored,
  })

  const issue = { owner: context.repo.owner, repo: context.repo.repo, issue_number: pr.number }
  const comments = await github.paginate(github.rest.issues.listComments, issue)
  const existing = comments.find(c => c.user?.login === 'github-actions[bot]' && c.body?.includes(MARKER))
  if (existing) {
    await github.rest.issues.updateComment({
      owner: context.repo.owner,
      repo: context.repo.repo,
      comment_id: existing.id,
      body,
    })
  } else {
    await github.rest.issues.createComment({ ...issue, body })
  }
}

module.exports = {
  MARKER,
  normalizeName,
  parseGroupNames,
  findLinkedPulls,
  previewUrl,
  commentBody,
  resolveSettings,
  newGroups,
  run,
}
