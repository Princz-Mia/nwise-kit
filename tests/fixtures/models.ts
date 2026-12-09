/** A, B and C over [0, 1] with A=1 implies B=1: six valid configurations. */
export const golden = {
  schemaVersion: 1,
  id: 'golden',
  strength: 2,
  parameters: { A: [0, 1], B: [0, 1], C: [0, 1] },
  constraints: [{ id: 'a-needs-b', rule: { implies: [{ eq: ['A', 1] }, { eq: ['B', 1] }] } }],
} as const;

/** Builds golden rows from strings such as "011", read as A, B, C. */
export function goldenRows(...configs: string[]): { id: string; values: Record<string, number> }[] {
  return configs.map((config, i) => ({
    id: `row-${String(i)}-${config}`,
    values: { A: Number(config[0]), B: Number(config[1]), C: Number(config[2]) },
  }));
}

export const checkout = {
  schemaVersion: 1,
  id: 'checkout-access',
  strength: 2,
  parameters: {
    role: ['guest', 'member', 'admin'],
    plan: ['free', 'premium'],
    newCheckout: [false, true],
    region: ['EU', 'US'],
  },
  constraints: [
    {
      id: 'guest-has-free-plan',
      rule: { implies: [{ eq: ['role', 'guest'] }, { eq: ['plan', 'free'] }] },
    },
  ],
} as const;

const SWITCH_NAMES = Array.from({ length: 17 }, (_, i) => `p${String(i).padStart(2, '0')}`);

/**
 * Seventeen switches, p00 to p16, where p16 may be on only when all the
 * others are. With p16 off every setting of the other sixteen is valid,
 * 65,536 configurations, and the one with all seventeen on comes last in
 * canonical order: 65,537 valid of 131,072 raw.
 */
export const switches = {
  schemaVersion: 1,
  id: 'switches',
  strength: 2,
  parameters: Object.fromEntries(SWITCH_NAMES.map((name) => [name, [0, 1]])),
  constraints: [
    {
      id: 'last-needs-all',
      rule: {
        or: [
          { eq: ['p16', 0] },
          { and: SWITCH_NAMES.slice(0, 16).map((name) => ({ eq: [name, 1] })) },
        ],
      },
    },
  ],
};

/** Builds switch rows from strings of seventeen digits, read as p00 to p16. */
export function switchRows(...configs: string[]): { id: string; values: Record<string, number> }[] {
  return configs.map((config, i) => ({
    id: `row-${String(i)}`,
    values: Object.fromEntries(SWITCH_NAMES.map((name, p) => [name, Number(config[p])])),
  }));
}
