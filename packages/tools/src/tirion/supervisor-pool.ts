import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { type SubagentSessionStore, SubagentSupervisor } from "@future-agi/omega-core";

/**
 * The id every Tirion run used before supervisors were shared. Records written with it before an
 * upgrade are still swept, by a short-lived supervisor of this id: see {@link sweepLegacy}.
 */
export const LEGACY_SUPERVISOR_ID = "sunset-tirion-worker";

/** The error a swept session is marked failed with. */
export const STALE_SESSION_REASON = "the crew process that ran it is gone";

/**
 * The supervisor id of a session file: the fixed id plus a short hash of the resolved path. It is
 * the same after a restart, so `sweepStaleSessions` recognises the sessions of a crew process that is
 * gone, and differs per run directory, so two run directories can be active in one process (Omega
 * refuses two supervisors with one id in a process).
 */
export function supervisorIdFor(sessionFile: string): string {
  const hash = createHash("sha256").update(resolve(sessionFile)).digest("hex").slice(0, 12);
  return `${LEGACY_SUPERVISOR_ID}-${hash}`;
}

export interface SupervisorLease {
  supervisor: SubagentSupervisor;
  /** Ends this run's use; the last use disposes the supervisor. Safe to call twice. */
  release: () => void;
}

export interface AcquireOptions {
  /** Opens the session store of the file; called once per shared supervisor. */
  openStore: (sessionFile: string) => SubagentSessionStore;
  /** Told how many stale sessions the sweep at creation marked failed. */
  onSwept?: (count: number, supervisorId: string) => void;
}

interface Entry {
  users: number;
  ready: Promise<SubagentSupervisor>;
}

const pool = new Map<string, Entry>();
let legacyChain: Promise<unknown> = Promise.resolve();

/**
 * Sweeps records of the plain legacy id in `store`. One legacy supervisor at a time in the process:
 * two run directories may sweep at once and Omega refuses a second supervisor with the same id. It
 * cannot touch a session of this process: every session this code starts carries the hashed id.
 */
function sweepLegacy(store: SubagentSessionStore): Promise<number> {
  const next = legacyChain.then(async () => {
    const legacy = new SubagentSupervisor({ store, supervisorId: LEGACY_SUPERVISOR_ID });
    try {
      return (await legacy.sweepStaleSessions(STALE_SESSION_REASON)).length;
    } finally {
      legacy.dispose();
    }
  });
  legacyChain = next.catch(() => undefined);
  return next;
}

async function create(file: string, options: AcquireOptions): Promise<SubagentSupervisor> {
  const store = options.openStore(file);
  const supervisorId = supervisorIdFor(file);
  const supervisor = new SubagentSupervisor({ store, supervisorId });
  try {
    // Before any run starts on it: no session of this supervisor is active yet, and a session of
    // another supervisor in this process is in another file.
    const swept = (await supervisor.sweepStaleSessions(STALE_SESSION_REASON)).length;
    const legacy = await sweepLegacy(store);
    options.onSwept?.(swept + legacy, supervisorId);
    return supervisor;
  } catch (error) {
    supervisor.dispose();
    throw error;
  }
}

/**
 * The supervisor shared by every run of this process on `sessionFile`, made and swept by the first
 * run and disposed when the last one releases it. A failed creation is not kept: the next run tries
 * again.
 */
export async function acquireSupervisor(
  sessionFile: string,
  options: AcquireOptions,
): Promise<SupervisorLease> {
  const file = resolve(sessionFile);
  let entry = pool.get(file);
  if (entry === undefined) {
    const created: Entry = { users: 0, ready: create(file, options) };
    pool.set(file, created);
    created.ready.catch(() => {
      if (pool.get(file) === created) pool.delete(file);
    });
    entry = created;
  }
  const current = entry;
  current.users += 1;
  let supervisor: SubagentSupervisor;
  try {
    supervisor = await current.ready;
  } catch (error) {
    current.users -= 1;
    throw error;
  }
  let released = false;
  return {
    supervisor,
    release: () => {
      if (released) return;
      released = true;
      current.users -= 1;
      if (current.users > 0) return;
      if (pool.get(file) === current) pool.delete(file);
      supervisor.dispose();
    },
  };
}

/** The number of runs using the supervisor of `sessionFile`; 0 when there is none. For tests. */
export function supervisorUsers(sessionFile: string): number {
  return pool.get(resolve(sessionFile))?.users ?? 0;
}
