# Task 041: the test inventory skips Java files whose annotations nest too deep to parse

Repository clone: the current working directory, based on main. Do not push.

On the night of 2026-12-20 the controller ran out of heap twice (2 GB, then 5 GB) while the Scout
built the test inventory of `sunset-shift-fleet/springdoc-openapi`. The cause is one test file,
`springdoc-openapi-tests/springdoc-openapi-function-webmvc-tests/src/test/java/test/org/springdoc/api/v30/app174/SpringDocApp174Test.java`,
which nests annotations seven deep inside an array, for example
`@RouterOperations({ @RouterOperation(operation = @Operation(responses = @ApiResponse(content = @Content(array = @ArraySchema(schema = @Schema(implementation = String.class)))))), ... })`.
The Java parser used by `inventoryJava` in `packages/challenger/src/inventory.ts` grows about two
times per level of nesting. Measured on one annotation, parse time and heap used afterwards:
depth 4: 252 ms, 210 MB; depth 5: 555 ms, 324 MB; depth 6: 1316 ms, 661 MB; depth 7: 2985 ms,
1025 MB. The springdoc file has several such annotations and never finishes.

1. Before parsing a `.java` file, compute the deepest nesting of annotations: how many annotations
   are open at once, where an annotation is `@Name(` (qualified names included) and stays open until
   its matching `)`. Skip comments (`//`, `/* */`), string and character literals and text blocks
   (`"""`), and do not count `@interface`. Write it as a small single-pass scanner without regular
   expressions that have nested or overlapping repetition.
2. Export the limit as a named constant, `MAX_ANNOTATION_DEPTH = 4`. When the depth is above it, do
   not parse the file. Add an `InventoryError` for it with line 1 (or the line where the limit was
   passed) and the message `not parsed: annotations nested <n> deep, over the limit of 4`. The file
   is still listed in `inventory.files` with its sha256, as now, so the frozen-test hash check still
   covers it. Its methods are not listed. Nothing else in the inventory changes.
3. Make sure every caller that reads `errors` (the Scout's `testParseErrors`, the Characterizer, the
   Challenger) treats this error the same way as a parse error today, and that no caller crashes
   or refuses the whole module because of it.
4. Tests beside the code: the depth scanner (plain nesting, arrays of annotations, annotations in
   comments, strings and text blocks, `@interface`, qualified names); a file at depth 4 is parsed;
   a file at depth 7 built like the springdoc one is skipped quickly (under one second) with the
   error above and its sha256 still listed; `buildInventory` on a folder with both. Do not copy the
   springdoc file; write your own small fixture in the same shape. New code keeps at least 80% line
   coverage.

Run `pnpm typecheck`, `pnpm lint` and the whole `pnpm test` once, as the last step after every edit.
All must pass. Then commit with:
`git commit -m "Skip Java test files whose annotations nest too deep to parse"`
