# Task 107c: promise phrases only

Change only `packages/crew/src/finding-answer.ts` and its test. Do not commit, do not touch docs.

A reviewer found that `PROMISES` still drops sentences that are evidence: "This will change the
default on Java 8.", "The output will look different on Java 17." and "We will not compile on Java 8."
Remove the bare `will <verb>` phrases (`will fix`, `will address`, `will handle`, `will look`,
`will update`, `will change`), and replace `i will`, `we will`, `i shall`, `we shall`, `i'll`, `we'll`
and `going to` with phrases that name later work by the author: the same subjects (`i will`, `we will`,
`i'll`, `we'll`, `i shall`, `we shall`, `i am going to`, `we are going to`, `i'm going to`,
`we're going to`) followed by one of `fix`, `address`, `handle`, `look`, `update`, `change`, `add`,
`remove`, `do`, `open`, `follow`, `take`, `revisit`, `investigate`, `make`, `clean`. Build that list from
the two short lists in the code instead of writing every pair out. Keep the passive ones (`will be
fixed`, `will be addressed`, `will be handled`, `will be done`, `will follow up`) and every "in a later
…", "in a follow up", "in a separate …" and "fix it later" phrase.

Tests: the three sentences above stay; "This is going to fail on Java 8." stays; "We'll fix this in the
next commit.", "I am going to update the plugin." and "This will be fixed." go. Run the test file,
`pnpm typecheck` and `pnpm lint`.
