import { runSecurityAndFsSuite } from './01_security_fs.mjs';
import { runStatePersistenceSuite } from './02_state_persist.mjs';
import { runGitAndCheckpointSuite } from './03_git_checkpoint.mjs';
import { runPtyAndAcpSuite } from './04_pty_acp_flow.mjs';
import { runChromeE2eSuite } from './05_chrome_e2e.mjs';
import { runWorktreeAndSplitChromeSuite, runWorktreeApiSuite } from './06_worktree_split.mjs';

const isSmoke = process.argv.includes('--smoke');

async function main() {
  const startedAt = Date.now();
  const summaries = [];

  summaries.push(await runSecurityAndFsSuite(3791));
  summaries.push(await runGitAndCheckpointSuite(3793));
  summaries.push(await runWorktreeApiSuite(3796));

  if (!isSmoke) {
    summaries.push(await runStatePersistenceSuite(3792));
    summaries.push(await runPtyAndAcpSuite(3794));
    summaries.push(await runChromeE2eSuite(3795, 9241));
    summaries.push(await runWorktreeAndSplitChromeSuite(3797, 9242));
  }

  console.log('\n══════════════════════════════════════════════════════════');
  console.log(`  ANTIGRAVITY WEB CLIENT QA SUMMARY (${isSmoke ? 'SMOKE' : 'FULL'})`);
  console.log('══════════════════════════════════════════════════════════');

  let total = 0;
  let passed = 0;
  const allFailures = [];

  for (const s of summaries) {
    total += s.total;
    passed += s.passed;
    allFailures.push(...s.failed.map((f) => ({ suite: s.suiteName, ...f })));
    const badge = s.failed.length === 0 ? 'PASS' : 'FAIL';
    console.log(`  ${badge} | ${s.passed}/${s.total} | ${s.suiteName}`);
  }

  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
  console.log('──────────────────────────────────────────────────────────');
  console.log(`  TOTAL: ${passed}/${total} passed, ${allFailures.length} failed (${elapsedSec}s)`);
  console.log('══════════════════════════════════════════════════════════');

  if (allFailures.length > 0) {
    console.error('\nFAILED ASSERTIONS:');
    for (const f of allFailures) {
      console.error(`  - [${f.id}] ${f.desc} (${f.detail})`);
    }
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('\nQA FATAL ERROR:', err);
  process.exit(1);
});
