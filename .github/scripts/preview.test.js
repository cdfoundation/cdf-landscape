'use strict'

// Unit tests for preview.js. Run with: node --test '.github/scripts/*.test.js'

const test = require('node:test')
const assert = require('node:assert/strict')
const {
  MARKER,
  normalizeName,
  parseGroupNames,
  findLinkedPulls,
  previewUrl,
  commentBody,
  resolveSettings,
  newGroups,
  run,
} = require('./preview.js')

const SETTINGS_REPO = 'cncf/landscape2-sites'
const SETTINGS_FILE = 'cdf/settings.yml'

test('normalizeName matches landscape2 normalize_name', () => {
  // Cases from landscape2's test_normalize_name_keeps_current_output
  // (crates/core/src/util/tests.rs).
  const cases = [
    ['Test Project', 'test-project'],
    ['Test  Project  ', 'test-project'],
    ['Test___Project', 'test-project'],
    ['Test-Project-', 'test-project'],
    ['Test--Project', 'test-project'],
    ['Test/Project', 'test-project'],
    ['Test@Project', 'test-project'],
    [' Foo', '-foo'],
    ['-Lead', '-lead'],
    ['(Beta) Tools', '-beta-tools'],
    ['C++', 'c++'],
    ['中文项目', '中文项目'],
    ['云原生计算基金会', '云原生计算基金会'],
    ['日本語プロジェクト', '日本語プロジェクト'],
    ['한국어 프로젝트', '한국어-프로젝트'],
    ['Проект', 'проект'],
    ['مشروع', 'مشروع'],
    ['中文 Project', '中文-project'],
    ['Test_中文_Project', 'test-中文-project'],
    ['Test---中文', 'test-中文'],
    ['Test/中文', 'test-中文'],
    ['Test@中文#Project', 'test-中文-project'],
    ['हिन्दी', 'ह-न-द'],
    ['Café', 'cafe'],
    ['𝐀𝐁𝐂 𐐀𐐨', '𝐀𝐁𝐂-𐐨𐐨'],
    ['a 🙂 b 🙂 ', 'a-b'],
    ['Rocket 🚀 Launch', 'rocket-launch'],
    ['ΟΔΥΣΣΕΥΣ', 'οδυσσευσ'],
    ['İstanbul', 'i̇stanbul'],
    // Group names in the CDF settings.
    ['Projects and products', 'projects-and-products'],
    ['DataOps', 'dataops'],
  ]
  for (const [name, expected] of cases) {
    assert.equal(normalizeName(name), expected, `name: ${name}`)
  }
})

const SETTINGS = `# Settings
foundation: CDF

# Groups (optional)
#
# groups:
#   - name: <GROUP_NAME>
#
groups:
  - name: Projects and products
    categories:
      - CI & Pipeline Orchestration
      - name: not a group
  - name: "Members"
    alias: members
    categories:
      - CDF Members
  - name: 'Data Ops' # inline comment
    categories: []
  - name: Plain # inline comment
    categories: []

# Header (optional)
header:
  - name: not a group either
`

test('parseGroupNames reads the groups section only', () => {
  assert.deepEqual(parseGroupNames(SETTINGS), [
    'Projects and products',
    'Members',
    'Data Ops',
    'Plain',
  ])
})

test('parseGroupNames returns nothing without a groups section', () => {
  assert.deepEqual(parseGroupNames('foundation: CDF\n'), [])
  assert.deepEqual(parseGroupNames('# groups:\n#   - name: X\n'), [])
})

test('parseGroupNames accepts CRLF line endings', () => {
  assert.deepEqual(parseGroupNames('groups:\r\n  - name: A\r\n  - name: B\r\n'), ['A', 'B'])
})

test('findLinkedPulls returns unique pull request numbers in order', () => {
  const body = [
    'Settings: https://github.com/cncf/landscape2-sites/pull/235',
    'Files: https://github.com/cncf/landscape2-sites/pull/235/files',
    'Also https://github.com/cncf/landscape2-sites/pull/12.',
    'Not this repo: https://github.com/cncf/landscape2/pull/99',
    'Not this repo either: https://github.com/cncf/landscape2-sitesX/pull/98',
  ].join('\n')
  assert.deepEqual(findLinkedPulls(body, SETTINGS_REPO), [235, 12])
})

test('findLinkedPulls handles a missing body', () => {
  assert.deepEqual(findLinkedPulls(null, SETTINGS_REPO), [])
  assert.deepEqual(findLinkedPulls(undefined, SETTINGS_REPO), [])
})

const URL_ARGS = {
  landscapeUrl: 'https://landscape.example',
  repo: 'someone/cdf-landscape',
  sha: 'a'.repeat(40),
  dataFile: 'landscape.yml',
  logosPath: 'hosted_logos',
  settingsFile: SETTINGS_FILE,
}
const RAW = `https://raw.githubusercontent.com/someone/cdf-landscape/${'a'.repeat(40)}`

test('previewUrl with data and logos only', () => {
  assert.equal(previewUrl(URL_ARGS),
    `https://landscape.example/?overlay-data=${RAW}/landscape.yml&overlay-logos=${RAW}/hosted_logos`)
})

test('previewUrl with settings and group', () => {
  const settings = { repo: 'someone/landscape2-sites', sha: 'b'.repeat(40) }
  assert.equal(previewUrl({ ...URL_ARGS, settings, group: 'dataops' }),
    `https://landscape.example/?overlay-data=${RAW}/landscape.yml&overlay-logos=${RAW}/hosted_logos` +
    `&overlay-settings=https://raw.githubusercontent.com/someone/landscape2-sites/${'b'.repeat(40)}/cdf/settings.yml` +
    '&group=dataops')
})

test('previewUrl encodes the group', () => {
  assert.match(previewUrl({ ...URL_ARGS, group: '中文' }), /&group=%E4%B8%AD%E6%96%87$/)
})

const BODY_ARGS = {
  sha: 'a'.repeat(40),
  url: 'https://preview',
  settingsRepo: SETTINGS_REPO,
  settingsFile: SETTINGS_FILE,
  groups: [],
  ignored: [],
}

test('commentBody without settings', () => {
  const body = commentBody(BODY_ARGS)
  assert.ok(body.startsWith(`${MARKER}\n### [Preview the changes](https://preview)\n`))
  assert.match(body, /this pull request at commit aaaaaaa and the settings of the deployed landscape\./)
  assert.match(body, /link that pull request in this description/)
  assert.doesNotMatch(body, /depends on/)
  assert.doesNotMatch(body, /not used/)
})

const SETTINGS_ARG = { ref: `${SETTINGS_REPO}#235`, repo: 'x/y', sha: 'b'.repeat(40) }

test('commentBody with settings states the dependency first', () => {
  const body = commentBody({ ...BODY_ARGS, settings: SETTINGS_ARG })
  const lines = body.split('\n')
  assert.equal(lines[1], `**This pull request depends on ${SETTINGS_REPO}#235**, which changes \`${SETTINGS_FILE}\`. The landscape looks like this preview only when both are merged.`)
  assert.equal(lines[3], '### [Preview the changes](https://preview)')
  assert.match(body, /this pull request at commit aaaaaaa and cncf\/landscape2-sites#235 at commit bbbbbbb\./)
  assert.doesNotMatch(body, /opens the/)
})

test('commentBody names the group the link opens and links the others', () => {
  const body = commentBody({
    ...BODY_ARGS,
    settings: SETTINGS_ARG,
    groups: [
      { name: 'DataOps', url: 'https://preview&group=dataops' },
      { name: 'MLOps', url: 'https://preview&group=mlops' },
    ],
  })
  assert.match(body, /The link opens the DataOps group, which cncf\/landscape2-sites#235 adds\. It also adds: \[MLOps\]\(https:\/\/preview&group=mlops\)\./)
  assert.doesNotMatch(body, /\[DataOps\]/)
})

test('commentBody lists the links that were not used', () => {
  const body = commentBody({ ...BODY_ARGS, ignored: ['cncf/landscape2-sites#1 is not open'] })
  assert.match(body, /\n\nLinks to settings pull requests that were not used:\n\n- cncf\/landscape2-sites#1 is not open\.\n/)
})

// A fake GitHub client. `pulls` maps a settings pull request number to its
// data and files (or an error status); `files` maps "owner/repo@ref:path" to
// file text (ref is empty for the default branch).
function fakeGithub ({ landscapePulls = [], pulls = {}, files = {}, comments = [] } = {}) {
  const calls = []
  const notFound = () => Object.assign(new Error('Not Found'), { status: 404 })
  const rest = {
    pulls: {
      list: async () => ({ data: landscapePulls }),
      get: async ({ pull_number: n }) => {
        const p = pulls[n]
        if (!p || p.error) throw p?.error ?? notFound()
        return { data: p.data }
      },
      listFiles: async ({ pull_number: n }) => ({ data: pulls[n].files.map(filename => ({ filename })) }),
    },
    repos: {
      getContent: async ({ owner, repo, path, ref }) => {
        const text = files[`${owner}/${repo}@${ref ?? ''}:${path}`]
        if (text === undefined) throw notFound()
        return { data: { content: Buffer.from(text).toString('base64'), encoding: 'base64' } }
      },
    },
    issues: {
      listComments: async () => ({ data: comments }),
      updateComment: async (args) => { calls.push(['update', args]) },
      createComment: async (args) => { calls.push(['create', args]) },
    },
  }
  return {
    calls,
    rest,
    paginate: async (fn, params) => (await fn(params)).data,
  }
}

function settingsPull ({ number, state = 'open', headRepo = 'someone/landscape2-sites', sha = 'b'.repeat(40), changes = [SETTINGS_FILE] }) {
  return {
    [number]: {
      data: { state, head: { repo: headRepo ? { full_name: headRepo } : null, sha } },
      files: changes,
    },
  }
}

test('resolveSettings uses the single usable pull request', async () => {
  const github = fakeGithub({ pulls: settingsPull({ number: 235 }) })
  const result = await resolveSettings({ github, settingsRepo: SETTINGS_REPO, settingsFile: SETTINGS_FILE, numbers: [235] })
  assert.deepEqual(result, {
    settings: { ref: `${SETTINGS_REPO}#235`, repo: 'someone/landscape2-sites', sha: 'b'.repeat(40) },
    ignored: [],
  })
})

test('resolveSettings explains each ignored link', async () => {
  const github = fakeGithub({
    pulls: {
      ...settingsPull({ number: 1, state: 'closed' }),
      ...settingsPull({ number: 2, headRepo: null }),
      ...settingsPull({ number: 3, changes: ['other/settings.yml'] }),
      4: { error: Object.assign(new Error('Server Error'), { status: 500 }) },
    },
  })
  const result = await resolveSettings({ github, settingsRepo: SETTINGS_REPO, settingsFile: SETTINGS_FILE, numbers: [1, 2, 3, 4, 5] })
  assert.equal(result.settings, undefined)
  assert.deepEqual(result.ignored, [
    `${SETTINGS_REPO}#1 is not open`,
    `${SETTINGS_REPO}#2 has no head repository`,
    `${SETTINGS_REPO}#3 does not change ${SETTINGS_FILE}`,
    `${SETTINGS_REPO}#4 could not be read (500)`,
    `${SETTINGS_REPO}#5 could not be read (404)`,
  ])
})

test('resolveSettings uses nothing when two pull requests are usable', async () => {
  const github = fakeGithub({ pulls: { ...settingsPull({ number: 1 }), ...settingsPull({ number: 2 }) } })
  const result = await resolveSettings({ github, settingsRepo: SETTINGS_REPO, settingsFile: SETTINGS_FILE, numbers: [1, 2] })
  assert.equal(result.settings, undefined)
  assert.deepEqual(result.ignored, [
    `${SETTINGS_REPO}#1, ${SETTINGS_REPO}#2 all change ${SETTINGS_FILE}; link only one to use its settings`,
  ])
})

test('resolveSettings checks at most five links', async () => {
  const github = fakeGithub()
  const result = await resolveSettings({ github, settingsRepo: SETTINGS_REPO, settingsFile: SETTINGS_FILE, numbers: [1, 2, 3, 4, 5, 6] })
  assert.equal(result.ignored.length, 6)
  assert.equal(result.ignored[5], `only the first 5 linked ${SETTINGS_REPO} pull requests were checked`)
})

const DEPLOYED = 'groups:\n  - name: Projects and products\n  - name: Members\n'
const PROPOSED = DEPLOYED + '  - name: DataOps\n'

test('newGroups returns the groups that are not deployed', async () => {
  const github = fakeGithub({
    files: {
      [`cncf/landscape2-sites@:${SETTINGS_FILE}`]: DEPLOYED,
      [`someone/landscape2-sites@${'b'.repeat(40)}:${SETTINGS_FILE}`]: PROPOSED,
    },
  })
  const groups = await newGroups({
    github,
    settingsRepo: SETTINGS_REPO,
    settingsFile: SETTINGS_FILE,
    settings: { repo: 'someone/landscape2-sites', sha: 'b'.repeat(40) },
  })
  assert.deepEqual(groups, [{ name: 'DataOps', normalized: 'dataops' }])
})

test('newGroups treats a renamed group with the same normalized name as deployed', async () => {
  const github = fakeGithub({
    files: {
      [`cncf/landscape2-sites@:${SETTINGS_FILE}`]: DEPLOYED,
      [`someone/landscape2-sites@${'b'.repeat(40)}:${SETTINGS_FILE}`]: 'groups:\n  - name: Projects And Products\n',
    },
  })
  const groups = await newGroups({
    github,
    settingsRepo: SETTINGS_REPO,
    settingsFile: SETTINGS_FILE,
    settings: { repo: 'someone/landscape2-sites', sha: 'b'.repeat(40) },
  })
  assert.deepEqual(groups, [])
})

const SHA = 'a'.repeat(40)
const ENV = {
  LANDSCAPE_URL: 'https://landscape.example',
  DATA_FILE: 'landscape.yml',
  LOGOS_PATH: 'hosted_logos',
  SETTINGS_REPO,
  SETTINGS_FILE,
  OWNER: 'someone',
  REPO: 'cdf-landscape',
  BRANCH: 'feature',
  SHA,
}
const CONTEXT = { repo: { owner: 'cdfoundation', repo: 'cdf-landscape' } }

function landscapePull ({ body = '', sha = SHA, headRepo = 'someone/cdf-landscape' } = {}) {
  return { number: 42, body, head: { sha, repo: { full_name: headRepo } } }
}

function fakeCore () {
  const messages = []
  return { messages, info: m => messages.push(['info', m]), warning: m => messages.push(['warning', m]) }
}

test('run creates a comment when there is none', async () => {
  const github = fakeGithub({ landscapePulls: [landscapePull()] })
  await run({ github, context: CONTEXT, core: fakeCore(), env: ENV })
  assert.equal(github.calls.length, 1)
  const [kind, args] = github.calls[0]
  assert.equal(kind, 'create')
  assert.equal(args.issue_number, 42)
  assert.match(args.body, /overlay-data=https:\/\/raw\.githubusercontent\.com\/someone\/cdf-landscape\/a{40}\/landscape\.yml/)
  assert.doesNotMatch(args.body, /overlay-settings/)
})

test('run updates the existing preview comment', async () => {
  const github = fakeGithub({
    landscapePulls: [landscapePull()],
    comments: [
      { id: 1, user: { login: 'someone' }, body: MARKER },
      { id: 2, user: { login: 'github-actions[bot]' }, body: 'another bot comment' },
      { id: 3, user: { login: 'github-actions[bot]' }, body: `${MARKER}\nold` },
    ],
  })
  await run({ github, context: CONTEXT, core: fakeCore(), env: ENV })
  assert.deepEqual(github.calls.map(([kind, args]) => [kind, args.comment_id]), [['update', 3]])
})

test('run does nothing when no open pull request has this head', async () => {
  const core = fakeCore()
  const github = fakeGithub({
    landscapePulls: [landscapePull({ sha: 'c'.repeat(40) }), landscapePull({ headRepo: 'other/cdf-landscape' })],
  })
  await run({ github, context: CONTEXT, core, env: ENV })
  assert.deepEqual(github.calls, [])
  assert.match(core.messages[0][1], /No open pull request/)
})

test('run adds the settings overlay and links to new groups', async () => {
  const github = fakeGithub({
    landscapePulls: [landscapePull({ body: 'Settings: https://github.com/cncf/landscape2-sites/pull/235' })],
    pulls: settingsPull({ number: 235 }),
    files: {
      [`cncf/landscape2-sites@:${SETTINGS_FILE}`]: DEPLOYED,
      [`someone/landscape2-sites@${'b'.repeat(40)}:${SETTINGS_FILE}`]: PROPOSED,
    },
  })
  await run({ github, context: CONTEXT, core: fakeCore(), env: ENV })
  const body = github.calls[0][1].body
  const settingsParam = `&overlay-settings=https://raw.githubusercontent.com/someone/landscape2-sites/${'b'.repeat(40)}/cdf/settings.yml`
  assert.match(body, /depends on cncf\/landscape2-sites#235/)
  assert.ok(body.includes(`### [Preview the changes](https://landscape.example/?overlay-data=`), 'preview link')
  assert.ok(body.includes(`${settingsParam}&group=dataops)`), 'preview link has the settings and opens the new group')
  assert.match(body, /opens the DataOps group/)
})

test('run still comments when the groups cannot be compared', async () => {
  const core = fakeCore()
  const github = fakeGithub({
    landscapePulls: [landscapePull({ body: 'https://github.com/cncf/landscape2-sites/pull/235' })],
    pulls: settingsPull({ number: 235 }),
  })
  await run({ github, context: CONTEXT, core, env: ENV })
  assert.equal(github.calls.length, 1)
  assert.match(github.calls[0][1].body, /overlay-settings/)
  assert.doesNotMatch(github.calls[0][1].body, /group=|opens the/)
  assert.equal(core.messages[0][0], 'warning')
})
