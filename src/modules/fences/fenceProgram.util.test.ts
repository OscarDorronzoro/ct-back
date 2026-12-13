import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';

import {
  build, parse, sha256, evaluate, progress, localSeconds, e5, weekday, dayOf, dayTimeline,
  transitions, FenceProgramError,
} from './fenceProgram.util';

// Cases of the collar (collar_proto/test/fence_vectors.json, from tools/fence_program.py): the same
// file and the same results, exactly
const vectors = JSON.parse(fs.readFileSync(
  path.resolve(__dirname, '../../../test/fixtures/fence_vectors.json'),
  'utf8',
));

describe('fence program file', () => {
  it('is the same as the one of the collar, byte by byte', () => {
    const data = build(vectors.program);

    expect(data.toString('hex')).toBe(vectors.hex);
    expect(sha256(data)).toBe(vectors.sha256);
  });

  it('rounds to 1e-5 ° with the halves away from 0', () => {
    expect(e5(-32.000005)).toBe(-3200001);
    expect(e5(32.000005)).toBe(3200001);
    expect(e5(-61.2)).toBe(-6120000);
    expect(e5(-0.000004)).toBe(-0);
  });

  it('rejects what the collar would reject', () => {
    const program = vectors.program as { zones: { points: number[][] }[]; fences: number[][] };

    expect(() => build({ ...program, defaultFence: 9 })).toThrow(FenceProgramError);
    expect(() => build({ ...program, fences: [[]] })).toThrow(FenceProgramError);
    expect(() => build({
      ...program,
      zones: [{ points: [[-32.96, -61.2], [-32.96, -61.19]] }],
      fences: [[0]],
    })).toThrow(FenceProgramError);
    // A vertex too far from the origin of its zone (more than 0.32767 °)
    expect(() => build({
      ...program,
      zones: [{ points: [[-32.96, -61.2], [-32.96, -61.19], [-33.3, -61.2]] }],
      fences: [[0]],
      rules: [],
    })).toThrow(FenceProgramError);
  });
});

describe('fence that holds', () => {
  const program = parse(Buffer.from(vectors.hex, 'hex'));

  type Case = {
    time: string;
    unix: number;
    local: number;
    expected: Record<string, unknown> & { progress: number };
  };
  it.each(vectors.cases as Case[])('at $time', ({ unix, local, expected }) => {
    const { progress: expectedProgress, ...rest } = expected;

    expect(localSeconds(program, unix)).toBe(local);
    const active = evaluate(program, local);
    expect(active).toEqual(rest);
    expect(Number(progress(active, local).toFixed(6))).toBe(expectedProgress);
  });

  it('counts the weekdays from Sunday', () => {
    expect(weekday(dayOf('2026-12-13'))).toBe(0);
  });

  it('gives the day as segments, with the transitions', () => {
    const day = dayTimeline(program, '2026-12-11');

    expect(day.slice(0, 4)).toEqual([
      {
        from: '00:00', to: '08:00', fence: 0, rule: null, transition: null,
      },
      {
        from: '08:00', to: '13:40', fence: 1, rule: 0, transition: null,
      },
      {
        from: '13:40', to: '14:00', fence: 1, rule: 0, transition: { toFence: 2, corridor: null },
      },
      {
        from: '14:00', to: '17:30', fence: 2, rule: 1, transition: null,
      },
    ]);
    expect(day[day.length - 1].to).toBe('24:00');
  });

  it('finds the fence each transition comes from', () => {
    const found = transitions(program, dayOf('2026-12-07'), dayOf('2026-12-13'));

    expect(found).toEqual(expect.arrayContaining([
      expect.objectContaining({
        rule: 1, fromFence: 1, toFence: 2, corridor: null,
      }),
      expect.objectContaining({
        rule: 2, fromFence: 2, toFence: 3, corridor: 4,
      }),
    ]));
  });
});
