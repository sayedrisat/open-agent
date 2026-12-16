'use strict';

const config = require('./claim-bot/config.cjs');

const UPSTREAM = { owner: 'ankurdotio', repo: 'open-agent' };

function labelsOf(issue) {
  return (issue.labels || []).map((label) => typeof label === 'string' ? label : label.name);
}

function requiredMergedPulls(issue) {
  return Math.max(0, ...Object.entries(config.levels)
    .filter(([label]) => labelsOf(issue).includes(label))
    .map(([, required]) => required));
}

function parseReleaseMarkers(comments) {
  const releases = [];
  for (const comment of comments) {
    if (comment.user?.login !== 'github-actions[bot]') continue;
    for (const match of comment.body?.matchAll(/<!-- claim-bot:released (\{.*?\}) -->/g) || []) {
      try {
        releases.push(JSON.parse(match[1]));
      } catch {
        // Ignore malformed bot markers.
      }
    }
  }
  return releases;
}

module.exports = async function autoClaim({ github, core }) {
  const { data: viewer } = await github.rest.users.getAuthenticated();
  const login = viewer.login;
  const { owner, repo } = UPSTREAM;

  const assigned = await github.paginate(github.rest.issues.listForRepo, {
    ...UPSTREAM,
    state: 'open',
    assignee: login,
    per_page: 100,
  });
  const activeClaims = assigned.filter((issue) => !issue.pull_request
    && labelsOf(issue).some((label) => [config.labels.claimed, config.labels.inReview].includes(label)));
  if (activeClaims.length >= config.maxActiveClaims) {
    core.info(`@${login} already has an active claim; no issue was claimed.`);
    return;
  }

  const merged = await github.graphql(
    'query($search: String!) { search(query: $search, type: ISSUE, first: 1) { issueCount } }',
    { search: `repo:${owner}/${repo} is:pr is:merged author:${login}` },
  );
  const mergedPullCount = merged.search.issueCount;
  const issues = await github.paginate(github.rest.issues.listForRepo, {
    ...UPSTREAM,
    state: 'open',
    per_page: 100,
  });
  const available = issues
    .filter((issue) => !issue.pull_request
      && issue.state === 'open'
      && !(issue.assignees || []).length
      && labelsOf(issue).includes(config.labels.available)
      && requiredMergedPulls(issue) <= mergedPullCount)
    .sort((a, b) => a.number - b.number);

  for (const issue of available) {
    const comments = await github.paginate(github.rest.issues.listComments, {
      ...UPSTREAM,
      issue_number: issue.number,
      per_page: 100,
    });
    const cooledDown = parseReleaseMarkers(comments).some((release) =>
      release.login === login
      && Date.now() - Date.parse(release.time) < config.reclaimCooldownHours * 60 * 60 * 1000);
    if (cooledDown) continue;

    await github.rest.issues.createComment({ ...UPSTREAM, issue_number: issue.number, body: '/claim' });
    core.info(`Requested a claim on #${issue.number}: ${issue.title}. The upstream claim bot will confirm eligibility and assignment.`);
    return;
  }

  core.info('No available issue currently matches this account\'s claim level and cooldown rules.');
};
