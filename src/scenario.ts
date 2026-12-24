import { join } from "node:path";
import type { Turn } from "./runner.ts";

type Workspace = {
  files: ReadonlyMap<string, string>;
  changes: Turn["changes"];
};

type Check<T> = (observation: T) => void | Promise<void>;
type Observation = Turn & Workspace;
type Step = { user: string; intent: string; check?: Check<Observation> };

type Definition = {
  name: string;
  fixture: string;
  turns: [Step, ...Step[]];
  check?: Check<Workspace & { turns: readonly Observation[] }>;
  review?: string[];
};

export function scenario({ name, fixture, turns, check, review = [] }: Definition) {
  const intents = turns.map(({ intent }, i) => {
    if (!intent?.trim()) throw new Error(`${name}: missing intent for turn ${i + 1}`);
    return intent;
  });
  return {
    name,
    input: { fixture: join("fixtures", fixture), messages: turns.map(turn => turn.user) },
    intents,
    turnChecks: turns.map(turn => turn.check),
    check,
    review,
  };
}

export type Scenario = ReturnType<typeof scenario>;
