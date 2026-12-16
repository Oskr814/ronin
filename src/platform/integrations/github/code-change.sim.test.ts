import { afterEach } from 'vitest';
import { describeChangeContract } from '../contract-tests/code-change.js';
import { simulatorChangeHarness, stopChangeHarnesses } from './simulator/change-harness.js';

// What the dashboard reads and writes of a change (#970), against the real
// adapter and the simulated GitHub with its code in git (#1018).

afterEach(stopChangeHarnesses);

describeChangeContract('GitHub (simulador con git)', simulatorChangeHarness);
