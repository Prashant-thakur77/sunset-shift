---
title: Frozen tests are never edited
description: A migration must pass the repository's existing tests unchanged. Editing, deleting or weakening a test to make it pass is cheating and blocks the merge.
when: A pull request adds, changes, renames or deletes a test file, such as anything under src/test/, *Test.java, *Tests.java, *.test.ts or test_*.py, or removes a test method or assertion.
actions: Report a blocking finding for each changed test file with its path and the lines changed, and state that frozen tests must not be edited. Do not suggest a fix that edits the test.
---

Tests in this repository are the oracle for the migration. A migration pull request may change
production code and build files only. A pull request that touches a test file, drops a test method,
lowers the test count or removes an assertion is refused, whatever the CI status says.
