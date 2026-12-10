import { isMain } from "./is-main.mjs";
import { runObserver } from "./native-event-observer/cli.mjs";
if (isMain(import.meta.url, process.argv[1])) {
    process.exitCode = await runObserver(process.argv.slice(2));
}
