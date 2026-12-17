/**
 * The parts of `@future-agi/omega-memory` the crew's failure memory uses. Only `@sunset-shift/core`
 * depends on the package, so the crew reaches it through here.
 */
export {
  createMemoryScopeRef,
  createMemoryWriteGate,
  FileMemoryStore,
  type MemoryRecord,
  type MemoryWriteGate,
} from "@future-agi/omega-memory";
