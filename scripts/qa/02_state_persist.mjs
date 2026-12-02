import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSuite, initGitRepo, startIsolatedServer } from './helpers.mjs';

function getOpt(session, idOrCat) {
  return (session.configOptions || []).find(
    (o) => o.id === idOrCat || o.category === idOrCat,
  );
}

export async function runStatePersistenceSuite(port = 3792) {
  const suite = createSuite('02. State Persistence (Model/Thinking/Mode, Multi-Workspace & Restart)');
  const rootParent = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-qa-persist-'));
  const repoA = path.join(rootParent, 'repo alpha');
  const repoB = path.join(rootParent, 'repo beta');
  const stateDir = path.join(rootParent, 'state');

  initGitRepo(repoA, { 'a.txt': 'hello A\n' });
  initGitRepo(repoB, { 'b.txt': 'hello B\n' });

  let srv1 = await startIsolatedServer({ port, cwd: repoA, stateDir });
  let sessionAId = '';
  let chosenModel = '';
  let chosenThought = '';
  let chosenMode = '';

  try {
    // Create session S1 in repoA and pick a NON-DEFAULT model, thinking level, and mode
    const s1Res = await fetch(`${srv1.base}/api/sessions`, {
      method: 'POST',
      headers: srv1.headers,
      body: JSON.stringify({ cwd: repoA }),
    }).then((r) => r.json());
    const s1 = s1Res.session;
    sessionAId = s1.sessionId;

    const modelOpt = getOpt(s1, 'model');
    const thoughtOpt = getOpt(s1, 'thought_level');
    const modeOpt = getOpt(s1, 'mode');

    const altModel = modelOpt?.options?.find((o) => o.value !== String(modelOpt.currentValue));
    const altThought = thoughtOpt?.options?.find((o) => o.value !== String(thoughtOpt.currentValue));
    const altMode = modeOpt?.options?.find((o) => o.value !== String(modeOpt.currentValue));

    if (altModel) {
      chosenModel = altModel.value;
      await fetch(`${srv1.base}/api/sessions/${sessionAId}/config`, {
        method: 'POST',
        headers: srv1.headers,
        body: JSON.stringify({ configId: modelOpt.id, value: chosenModel }),
      });
    }
    if (altThought) {
      chosenThought = altThought.value;
      await fetch(`${srv1.base}/api/sessions/${sessionAId}/config`, {
        method: 'POST',
        headers: srv1.headers,
        body: JSON.stringify({ configId: thoughtOpt.id, value: chosenThought }),
      });
    }
    if (altMode) {
      chosenMode = altMode.value;
      await fetch(`${srv1.base}/api/sessions/${sessionAId}/config`, {
        method: 'POST',
        headers: srv1.headers,
        body: JSON.stringify({ configId: modeOpt.id, value: chosenMode }),
      });
    }

    // M1-01: Creating a new session S2 immediately inherits last chosen Model / Thinking / Mode
    const s2Res = await fetch(`${srv1.base}/api/sessions`, {
      method: 'POST',
      headers: srv1.headers,
      body: JSON.stringify({ cwd: repoA }),
    }).then((r) => r.json());
    const s2 = s2Res.session;
    const s2Model = String(getOpt(s2, 'model')?.currentValue || '');
    const s2Thought = String(getOpt(s2, 'thought_level')?.currentValue || '');
    const s2Mode = String(getOpt(s2, 'mode')?.currentValue || s2.currentModeId || '');
    suite.assert(
      'M1-01',
      'New session automatically inherits user last-chosen Model/Thinking/Mode',
      (!chosenModel || s2Model === chosenModel) &&
        (!chosenThought || s2Thought === chosenThought) &&
        (!chosenMode || s2Mode === chosenMode),
      `model=${s2Model}/${chosenModel}, thought=${s2Thought}/${chosenThought}, mode=${s2Mode}/${chosenMode}`,
    );

    // M1-07: Toggle Auto-Approve ON so we verify persistence across full server restart
    await fetch(`${srv1.base}/api/auto-approve`, {
      method: 'POST',
      headers: srv1.headers,
      body: JSON.stringify({ enabled: true }),
    });

    // M4-06: Concurrent restart mutex stress test (must leave exactly 1 agy acp child)
    const [r1, r2] = await Promise.all([
      fetch(`${srv1.base}/api/restart`, { method: 'POST', headers: srv1.headers, body: '{}' }),
      fetch(`${srv1.base}/api/restart`, { method: 'POST', headers: srv1.headers, body: '{}' }),
    ]);
    let childCount = 0;
    try {
      const out = execFileSync('pgrep', ['-P', String(srv1.proc.pid)], { encoding: 'utf8' });
      childCount = out.trim().split('\n').filter(Boolean).length;
    } catch {
      childCount = 0;
    }
    suite.assert(
      'M4-06',
      'Concurrent ACP restarts serialize via mutex leaving exactly 1 child',
      r1.ok && r2.ok && childCount === 1,
      `r1=${r1.status}, r2=${r2.status}, childCount=${childCount}`,
    );

    // M1-03: Reloading S1 after ACP restart still retains its chosen Model/Thinking/Mode
    const loaded1 = await fetch(`${srv1.base}/api/sessions/${sessionAId}/load`, {
      method: 'POST',
      headers: srv1.headers,
      body: JSON.stringify({ cwd: repoA }),
    }).then((r) => r.json());
    const l1Model = String(getOpt(loaded1.session, 'model')?.currentValue || '');
    suite.assert(
      'M1-03',
      'Reloading session after ACP restart retains its chosen model',
      !chosenModel || l1Model === chosenModel,
      `loadedModel=${l1Model}, expected=${chosenModel}`,
    );

    // Cleanly close temporary S2 before stopping server
    await fetch(`${srv1.base}/api/sessions/${s2.sessionId}`, { method: 'DELETE', headers: srv1.headers });
  } finally {
    await srv1.stop();
  }

  // FULL SERVER RESTART from a DIFFERENT workspace (repoB) using the same isolated stateDir!
  const srv2 = await startIsolatedServer({ port, cwd: repoB, stateDir });
  try {
    // M1-07: Auto-Approve survived full server restart
    suite.assert(
      'M1-07',
      'Auto-Approve preference persists across full server restart',
      srv2.status.dangerouslySkipPermissions === true,
    );

    // M1-04: New session S3 after full restart STILL uses remembered model & thinking level!
    const s3Res = await fetch(`${srv2.base}/api/sessions`, {
      method: 'POST',
      headers: srv2.headers,
      body: JSON.stringify({ cwd: repoB }),
    }).then((r) => r.json());
    const s3Model = String(getOpt(s3Res.session, 'model')?.currentValue || '');
    const s3Thought = String(getOpt(s3Res.session, 'thought_level')?.currentValue || '');
    suite.assert(
      'M1-04',
      'Remembered model & thinking persist across full server restart',
      (!chosenModel || s3Model === chosenModel) && (!chosenThought || s3Thought === chosenThought),
      `model=${s3Model}/${chosenModel}, thought=${s3Thought}/${chosenThought}`,
    );

    // M2-02: Multi-workspace session aggregation (started in repoB, must STILL see repoA sessions if persisted by agy)
    // Wait briefly for background refreshSessions to complete
    await new Promise((r) => setTimeout(r, 800));
    const listRes = await fetch(`${srv2.base}/api/sessions`, { headers: srv2.headers }).then((r) => r.json());
    const hasEncodedCwd = listRes.sessions.some((s) => /%[0-9a-fA-F]{2}/.test(s.cwd));
    suite.assert(
      'M2-02',
      'Multi-workspace session list aggregates cleanly without percent-encoded CWDs',
      Array.isArray(listRes.sessions) && !hasEncodedCwd,
      `totalSessions=${listRes.sessions.length}`,
    );

    await fetch(`${srv2.base}/api/sessions/${s3Res.session.sessionId}`, { method: 'DELETE', headers: srv2.headers });
  } finally {
    await srv2.stop();
    fs.rmSync(rootParent, { recursive: true, force: true });
  }

  return suite.getSummary();
}
