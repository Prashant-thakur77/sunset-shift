/**
 * The network watch (task 096): whether the services the night cannot do without can be reached.
 *
 * A lost network is not a machine fault a restart repairs: the controller waits for it and goes on.
 * The network counts as lost only when none of the services answers; an answer with any HTTP status
 * means reachable, so an outage of one service changes nothing here.
 */
import type { CrewEvent, JsonObject } from "./types.js";

/** The GitHub API, the default base address of the crew's GitHub client. */
export const GITHUB_API_URL = "https://api.github.com";
/** SonarQube Cloud, the default base address of the crew's SonarQube client. */
export const SONARCLOUD_URL = "https://sonarcloud.io";
/** Time limit of one probe of one service. */
export const NETWORK_PROBE_TIMEOUT_MS = 5_000;
/** Time between two looks at the network while it is gone. */
export const NETWORK_LOOK_MS = 30_000;

export interface NetworkService {
  /** A name for people, said in `controller.network_lost`. */
  name: string;
  url: string;
}

export const DEFAULT_NETWORK_SERVICES: readonly NetworkService[] = [
  { name: "GitHub", url: GITHUB_API_URL },
  { name: "SonarQube Cloud", url: SONARCLOUD_URL },
];

/** One plain request to `url`; true when any HTTP answer came within `timeoutMs`. */
export type NetworkProbe = (url: string, timeoutMs: number) => Promise<boolean>;

export interface NetworkLook {
  /** At least one service answered. */
  up: boolean;
  /** Names of the services that did not answer. */
  unreachable: string[];
}

export interface NetworkWatch {
  look(): Promise<NetworkLook>;
  isUp(): Promise<boolean>;
}

/** An unauthenticated GET; any status is an answer. The body is not read. */
export const fetchProbe: NetworkProbe = async (url, timeoutMs) => {
  try {
    const res = await fetch(url, {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
    await res.body?.cancel();
    return true;
  } catch {
    return false;
  }
};

export interface NetworkWatchOptions {
  services?: readonly NetworkService[];
  /** Injected in tests; the default asks the service with `fetch`. */
  probe?: NetworkProbe;
  timeoutMs?: number;
}

export function networkWatch(options: NetworkWatchOptions = {}): NetworkWatch {
  const services = options.services ?? DEFAULT_NETWORK_SERVICES;
  const probe = options.probe ?? fetchProbe;
  const timeoutMs = options.timeoutMs ?? NETWORK_PROBE_TIMEOUT_MS;
  const look = async (): Promise<NetworkLook> => {
    const answers = await Promise.all(
      services.map((s) => probe(s.url, timeoutMs).catch(() => false)),
    );
    const unreachable = services.filter((_, i) => answers[i] !== true).map((s) => s.name);
    return { up: services.length === 0 || unreachable.length < services.length, unreachable };
  };
  return { look, isUp: async () => (await look()).up };
}

export const NETWORK_LOST_KIND = "controller.network_lost";
export const NETWORK_BACK_KIND = "controller.network_back";

/**
 * One outage at a time: `controller.network_lost` when it begins and `controller.network_back` when it
 * ends, each once. A process started again during an outage reads the open `network_lost` from the
 * night's earlier events and goes on with it, without a second event.
 */
export class NetworkOutage {
  private sinceMs: number | undefined;

  constructor(
    prior: readonly CrewEvent[],
    private readonly log: (kind: string, data: JsonObject) => void,
    private readonly now: () => Date,
  ) {
    const last = prior
      .filter((e) => e.kind === NETWORK_LOST_KIND || e.kind === NETWORK_BACK_KIND)
      .at(-1);
    if (last?.kind === NETWORK_LOST_KIND) {
      const at = Date.parse(last.ts);
      this.sinceMs = Number.isNaN(at) ? now().getTime() : at;
    }
  }

  /** Whether the network is gone now. */
  get lost(): boolean {
    return this.sinceMs !== undefined;
  }

  /** When the outage began; undefined when there is none. */
  get since(): Date | undefined {
    return this.sinceMs === undefined ? undefined : new Date(this.sinceMs);
  }

  /** The look found no service: begins an outage, unless one is open. */
  markLost(services: readonly string[]): void {
    if (this.sinceMs !== undefined) return;
    this.sinceMs = this.now().getTime();
    this.log(NETWORK_LOST_KIND, { services: [...services] });
  }

  /** The look found a service: ends the open outage, if any. */
  markBack(): void {
    if (this.sinceMs === undefined) return;
    const goneMs = Math.max(0, this.now().getTime() - this.sinceMs);
    this.sinceMs = undefined;
    this.log(NETWORK_BACK_KIND, { goneMs });
  }

  /** One look: records a loss or a return and says whether the network is up. */
  async look(watch: Pick<NetworkWatch, "look">): Promise<boolean> {
    const found = await watch.look();
    if (found.up) this.markBack();
    else this.markLost(found.unreachable);
    return found.up;
  }
}

export interface AwaitNetworkOptions {
  watch: Pick<NetworkWatch, "look">;
  outage: NetworkOutage;
  /** Time between two looks while the network is gone, in real milliseconds. */
  lookMs?: number;
  /** The wait between two checks of `open`; short, so the window's end acts at once. */
  pollMs?: number;
  /** False when waiting is over anyway: the window closed or a stop was asked for. */
  open: () => boolean;
  sleep?: (ms: number) => Promise<void>;
  /** Told about a look that threw; the caller emits its `CrewEvent`. */
  onFailed?: (error: unknown) => void;
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Waits until the network is up, or `open` says the wait is over. Returns whether it is up. A look
 * that throws counts as up: the watch itself failing is not a lost network.
 */
export async function awaitNetwork(options: AwaitNetworkOptions): Promise<boolean> {
  const lookMs = options.lookMs ?? NETWORK_LOOK_MS;
  const pollMs = Math.max(1, options.pollMs ?? 1_000);
  const sleep = options.sleep ?? realSleep;
  for (;;) {
    let up: boolean;
    try {
      up = await options.outage.look(options.watch);
    } catch (error) {
      options.onFailed?.(error);
      return true;
    }
    if (up) return true;
    const until = Date.now() + lookMs;
    while (Date.now() < until) {
      if (!options.open()) return false;
      await sleep(Math.min(pollMs, Math.max(1, until - Date.now())));
    }
    if (!options.open()) return false;
  }
}
