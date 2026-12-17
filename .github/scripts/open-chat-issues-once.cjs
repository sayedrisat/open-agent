'use strict';

const UPSTREAM = { owner: 'ankurdotio', repo: 'open-agent' };
const TARGET_DATE = '2026-12-17';

const candidates = [
  {
    key: 'empty-error-reply',
    title: '[Bug]: Assistant errors can leave an empty reply in the chat',
    duplicateTerms: ['pending assistant', 'empty assistant', 'assistant error', 'error event'],
    sourceStillAffected: (source) => /else if \(event\.type === 'error'\)\s*\{\s*setError\(event\.message\);\s*\}/.test(source),
    body: `## Expected behavior\n\nWhen the assistant stream returns an error, the chat should show the error message and remove the unfinished assistant reply placeholder.\n\n## Actual behavior\n\nThe client handles the SSE error event by setting an error alert, but it leaves the assistant-pending message in the message list. When the stream then ends, the blank assistant message remains below the alert.\n\n## Steps to reproduce\n\n1. Sign in and send a message in a chat.\n2. Cause the assistant request to fail after the SSE response has started (for example, make the agent return a stream error).\n3. Observe the error alert and the empty assistant message that remains in the transcript.\n\n## Environment\n\nQuietChat web client; any browser.`,
  },
  {
    key: 'new-chat-navigation-race',
    title: '[Bug]: A delayed first reply can navigate away from the chat the user opened',
    duplicateTerms: ['conversation event', 'navigate away', 'new chat redirect', 'first reply navigation'],
    sourceStillAffected: (source) => /if \(event\.conversationId === chatId\) return;[\s\S]{0,300}navigate\(`\/chats\/\$\{event\.conversationId\}`/.test(source),
    body: `## Expected behavior\n\nIf I leave a new conversation while its first reply is starting, the app should stay on the conversation I selected.\n\n## Actual behavior\n\nWhen the first message has no chatId, the client handles the stream's conversation event by navigating to the newly created conversation. If the user already opened another conversation while waiting for that event, this navigation takes them away from their selection.\n\n## Steps to reproduce\n\n1. Sign in and start a message from the empty new-chat screen.\n2. Before the conversation event arrives, quickly open an existing conversation in the sidebar (network throttling can make the timing easier to reproduce).\n3. Observe the app navigate back to the newly created chat when its conversation event arrives.\n\n## Environment\n\nQuietChat web client; most visible on a slow connection.`,
  },
];

function dhakaDate(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Dhaka',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const part = (type) => parts.find((item) => item.type === type)?.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

function isDuplicate(issue, candidate) {
  const haystack = `${issue.title || ''}\n${issue.body || ''}`.toLowerCase();
  return candidate.duplicateTerms.filter((term) => haystack.includes(term)).length >= 2;
}

async function getTextFile(github, path) {
  const { data } = await github.rest.repos.getContent({ ...UPSTREAM, path, ref: 'main' });
  if (Array.isArray(data) || data.type !== 'file') throw new Error(`Expected a file at ${path}`);
  return Buffer.from(data.content, 'base64').toString('utf8');
}

module.exports = async function openIssuesOnce({ github, core }) {
  if (dhakaDate() !== TARGET_DATE) {
    core.info(`Not opening issues: target date ${TARGET_DATE} has passed or has not arrived.`);
    return;
  }

  const [client, existingIssues] = await Promise.all([
    getTextFile(github, 'client/src/pages/ChatPage.tsx'),
    github.paginate(github.rest.issues.listForRepo, { ...UPSTREAM, state: 'all', per_page: 100 }),
  ]);

  for (const candidate of candidates) {
    if (!candidate.sourceStillAffected(client)) {
      core.info(`Skipping ${candidate.key}: latest upstream code no longer matches the reported bug.`);
      continue;
    }
    const duplicate = existingIssues.find((issue) => !issue.pull_request && isDuplicate(issue, candidate));
    if (duplicate) {
      core.info(`Skipping ${candidate.key}: it appears to overlap existing issue #${duplicate.number}.`);
      continue;
    }
    try {
      const { data: created } = await github.rest.issues.create({
        ...UPSTREAM,
        title: candidate.title,
        body: candidate.body,
      });
      core.info(`Opened ${candidate.key} as #${created.number}: ${created.html_url}`);
    } catch (error) {
      core.error(`Could not open ${candidate.key}: ${error.message}`);
    }
  }
};
