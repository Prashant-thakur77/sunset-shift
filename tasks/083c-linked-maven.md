# 083c: Maven below the home folder is not found inside the sandbox

On this machine Maven is `~/.sdkman/candidates/maven/current/bin/mvn`, where `current` is a symbolic
link to `3.10.3`. A real sandboxed build ends after 9 ms with exit code 1 and
`bwrap: execvp mvn: No such file or directory`, and `runMaven` returns it as a normal failed build.
Every build of a night would fail that way.

`planSandbox` (`packages/challenger/src/sandbox.ts`) mounts the real installation folder, but returns
the bare name (`program: input.program.includes("/") ? program : input.program`). Inside, the name is
looked up on `PATH`, whose entry goes through the hidden link.

1. Return the resolved path of the program always.
2. The same trap exists for the JDK: `JAVA_HOME` and the first `PATH` entry (`buildEnv` in
   `maven.ts`) may go through a link below a hidden folder, for example
   `~/.sdkman/candidates/java/current`. For a sandboxed run, give the build the real path of the JDK
   in both. An unsandboxed run stays as it is. Do the same for the tail repositories if they are
   passed by a path that goes through a link.
3. `bwrap: execvp <program>: ...` means the program never started. Treat it as the machine fault
   that `sandboxStartFault` describes, never as a failed build of the module, although bwrap had
   already written its `child-pid`. A build that prints such a line itself must not be taken for
   it: accept it only when it is the whole output of the run, apart from blank lines.
4. Tests, with fake programs in a temporary folder that stands for the home folder:
   - planSandbox with a program found on `PATH` through a linked folder returns the real path and
     mounts its installation;
   - a JDK given through a link gives the real path in `JAVA_HOME` and `PATH`;
   - the execvp output is a machine fault, and the same line inside a longer output is not;
   - where `bwrap` can start (use the existing helper that skips otherwise): a real run of a script
     found through a linked folder below the hidden home folder.
5. Run the challenger's tests, `pnpm -s typecheck` and `pnpm -s lint`. `bwrap` does not start in
   your own sandbox; the real run is checked outside it.

Change nothing else. Do not commit. Do not use command substitution in shell commands and do not
touch `.env.example`.
