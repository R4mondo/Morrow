// Opt-in only. Uses the shipped synthetic fixture, never a desktop vault.
import { writeFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { askAi, readAiConfig, vaultIsSynthetic } from './ai';
import { citedSourceNumbers } from './answerText';
import { DisclosureLog, verifyDisclosure } from './disclosure';
import { openWebDemo } from './webDemo';

const questions = [
  "Summarise the disputed chronology events: what happened, who says what, and the source for each.",
  "Trace the payment instructions in this case: which accounts and amounts, who sent and authorised them, with sources.",
  "Was the alleged 9 April 2025 verification call actually made? What evidence supports and contradicts it?",
  "What does Draft Amendment No 1 change compared to the Framework Supply Agreement?",
  "What does Schedule 4 say about Aldermere's bank details?",
  "What did the 2025-12-31 Swiss escrow certificate confirm?",
];

it.runIf(process.env.WOOP_LIVE_OLLAMA === '1')('runs M2 through loopback Ollama on synthetic evidence', async () => {
  const { session } = await openWebDemo();
  const state = session.getState();
  expect(vaultIsSynthetic(state)).toBe(true);
  expect(questions).toHaveLength(6);
  const before = JSON.stringify(state.docs);
  const endpoint = 'http://127.0.0.1:11434';
  const config = readAiConfig({
    VITE_WHOOP_OLLAMA_ENDPOINT: endpoint,
    VITE_WHOOP_OLLAMA_MODEL: process.env.VITE_WHOOP_OLLAMA_MODEL || undefined,
  });
  let data: string | null = null;
  const log = new DisclosureLog({ read: async () => data, write: async (s) => { data = s; } });
  const rows = [];
  for (const question of questions) {
    const start = Date.now();
    let requests = 0;
    const result = await askAi({
      state, question, mode: 'local', log, config, unreadable: new Set(), history: [],
      fetchImpl: async (url, init) => {
        if (url !== endpoint + '/api/chat' || init.method !== 'POST') throw new Error('Unexpected destination');
        requests++;
        return fetch(url, { ...init, redirect: 'error' });
      },
    });
    const refs = [...citedSourceNumbers(result.answer, result.sources.length)];
    rows.push({ question, requests, ms: Date.now() - start, refs, ...result });
    writeFileSync('ollama-run.json', JSON.stringify(rows, null, 2));
    console.log(rows.length, result.status, refs, result.answer.slice(0, 120));
  }
  const entries = await log.entries();
  expect(entries).toHaveLength(12);
  expect(await verifyDisclosure(entries)).toBe(true);
  expect(JSON.stringify(session.getState().docs)).toBe(before);
  await session.close();
  for (const row of rows.slice(0, 5)) {
    expect.soft(row.requests).toBe(1);
    expect.soft(row.status).toBe('answered');
    expect.soft(row.refs.length).toBeGreaterThan(0);
    expect.soft(row.answer).not.toContain('[citation removed]');
  }
  expect(rows[5]).toMatchObject({ requests: 0, status: 'no-source' });
}, 360_000);
