# Task 148: kept classes are written once and never pulled away

Seen in the tests with real JDKs: `no golden outputs: EEXIST: file already exists, mkdir '<SUNSET_HOME>/baselines/<hash>/classes/com/example/calc'`.
`recordGoldenInto` in `packages/challenger/src/behaviour.ts` deletes the folder `baselines/<hash>/classes` and copies the classes into it again. Two captures of the same classes at the same time (two modules
of a night, or a capture and a challenge that reads the kept classes) pull the folder away from each other. The capture then has no golden outputs.

Wanted: one helper `keepClasses(classesDir)` used for a module's own classes and for the siblings of task 146. The folder's name is the hash of its content, so:
- When it exists and its content has that hash, it is used as it is. It is never deleted then.
- Otherwise the classes are copied to a new temporary folder next to it (`mkdtemp`) and renamed into place. When the rename fails because somebody else was
  faster (`EEXIST`, `ENOTEMPTY`), the other one's folder is checked by its hash and used, and the temporary one is removed.
- A folder with another content (damaged, half written by an older version) is moved aside with a rename and then removed, not deleted in place.
Tests: ten calls at once for the same classes all succeed and leave one right folder; an existing right folder keeps its inode; a damaged one is replaced; no temporary folder remains.

No command may take more than 90 seconds. Run `pnpm typecheck`, `pnpm lint` and the test files next to the files you changed.
