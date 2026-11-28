/**
 * Runs everything on this machine: a local engine and the app. The ports stay
 * off RivetKit's defaults so this demo can run beside others.
 */
import { createRequire } from "node:module";
import { join } from "node:path";

const env = process.env;
env.RIVET_RUN_ENGINE ??= "1";
// The engine also binds this port + 1 and + 10, so leave a gap to other demos.
env.RIVET_RUN_ENGINE_PORT ??= "6450";
env.PUBLIC_RIVET_ENDPOINT ??= `http://127.0.0.1:${env.RIVET_RUN_ENGINE_PORT}`;
env.RIVETKIT_STORAGE_PATH ??= join(import.meta.dirname, "../.data/rivetkit");
env.PORT ??= "8131";
env.RIVETKIT_METRICS_PORT ??= "9431";

// RivetKit 3.0.7 starts its engine with a fixed 4 GiB log shard cap, and the
// engine exits at once when the disk has less free space than that. RivetKit
// then reports only `engine.health_check_failed`. The wrapper lowers the cap.
if (env.RIVET_ENGINE_BINARY_PATH === undefined) {
	const engineCli = createRequire(import.meta.resolve("rivetkit"))("@rivetkit/engine-cli");
	env.LOCAL_ENGINE_BINARY = engineCli.getEnginePath();
	env.LOCAL_ENGINE_LOG_MAX_DISK_BYTES ??= String(1024 ** 3);
	env.RIVET_ENGINE_BINARY_PATH = join(import.meta.dirname, "rivet-engine.sh");
}

await import("./main.ts");
