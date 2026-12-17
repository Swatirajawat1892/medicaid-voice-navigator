// Switches the free-test guard ON for the process that loads it: no provider keys, and connections to this computer only.
// Loaded before everything else in every free test command, and by every Vitest file. Never import it from anything a live test
// uses; the helpers are in provider-guard.mjs.
import { activateGuard } from "./provider-guard.mjs";

activateGuard();
