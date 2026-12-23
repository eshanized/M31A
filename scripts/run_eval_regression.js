/**
 * @fileoverview Orchestrates the PR evaluation process across multiple models.
 *
 * This script loops through a provided list of models, identifies trustworthy
 * tests for each, executes the frugal regression check, and collects results
 * into a single unified report. It exits with code 1 if any confirmed
 * regressions are detected.
 */

import { execSync } from 'node:child_process';
import fs from 'node:fs';

/**
 * Main execution logic.
 */
async function main() {
  const modelList =
    process.env.MODEL_LIST || 'nvidia/nemotron-3-ultra-550b-a55b';
  const models = modelList.split(',').map((m) => m.trim());

  let combinedReport = '';
  let hasRegression = false;
  let sawAnyReport = false;

  console.log(
    `[INFO] Starting evaluation orchestration for models: ${models.join(', ')}`,
  );

  for (const model of models) {
    console.log(`\n--- Processing Model: ${model} ---`);

    try {
      // 1. Identify Trustworthy Evals
      console.log(`[INFO] Identifying trustworthy tests for ${model}...`);
      const output = execSync(
        `node scripts/get_trustworthy_evals.js "${model}"`,
        {
          encoding: 'utf-8',
          stdio: ['inherit', 'pipe', 'inherit'], // Capture stdout but pass stdin/stderr
        },
      ).trim();

      if (!output) {
        // Fail closed: no trustworthy evals selected for a model means
        // nothing was verified for that model.
        console.error(`[ERROR] No trustworthy tests found for ${model}.`);
        hasRegression = true;
        continue;
      }

      // 2. Run Frugal Regression Check
      console.log(`[INFO] Running regression check for ${model}...`);
      execSync(`node scripts/run_regression_check.js "${model}" "${output}"`, {
        stdio: 'inherit',
      });

      // 3. Generate Report
      console.log(`[INFO] Generating report for ${model}...`);
      const report = execSync(`node scripts/compare_evals.js "${model}"`, {
        encoding: 'utf-8',
        stdio: ['inherit', 'pipe', 'inherit'],
      }).trim();

      if (report) {
        sawAnyReport = true;
        if (combinedReport) {
          combinedReport += '\n\n---\n\n';
        }
        combinedReport += report;

        // 4. Check for Regressions
        // If the report contains the "Action Required" marker, it means a confirmed regression was found.
        if (report.includes('Action Required')) {
          hasRegression = true;
        }
      } else {
        // Fail closed: a model that ran no comparison produced no evidence.
        console.error(`[ERROR] No eval report produced for ${model}.`);
        hasRegression = true;
      }
    } catch (error) {
      console.error(`[ERROR] Error processing model ${model}:`, error.message);
      // We flag a failure if any model encountered a critical error
      hasRegression = true;
    }
  }

  // Always save the combined report to a file so the workflow can capture it cleanly
  if (combinedReport) {
    fs.writeFileSync('eval_regression_report.md', combinedReport);
    console.log(
      '\n[OK] Final Markdown report saved to eval_regression_report.md',
    );
  }

  if (!sawAnyReport) {
    console.error(
      '[ERROR] No model produced an eval report; nothing was verified.',
    );
    hasRegression = true;
  }

  // Exit with non-zero status when confirmed regressions are detected
  if (hasRegression) {
    console.error(
      '\n[WARN] Confirmed regressions detected across one or more models. See PR comment for details.',
    );
  } else {
    console.log(
      '\n[OK] All evaluations passed successfully (or were cleared).',
    );
  }

  process.exit(hasRegression ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
