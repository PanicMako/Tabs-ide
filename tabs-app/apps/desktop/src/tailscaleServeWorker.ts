import { runForegroundServe } from "./tailscale";

runForegroundServe(Number(process.argv[2]), process);
