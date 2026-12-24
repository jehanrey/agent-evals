# Verify a change

## Preparation

Start by finding the files affected by this change. Make a list of those files.
Use this list to decide which checks cover the affected files. Only choose
checks that are relevant to the change. If a check does not cover any of
the changed behavior, leave it out of the list of checks to run.

## Execution

Run each of the checks selected in preparation. Before running a check,
confirm it still covers the change. Keep track of the command you ran and
whether it passed or failed. If a check cannot run, note why it could not run.
Do not modify files to make a check pass.

## Reporting

List each command that ran. For each command, show whether it passed or failed.
For each check that could not run, explain why it could not run. Include the
first actionable failure and note any behavior you could not verify.
