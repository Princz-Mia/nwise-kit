import { defineConfig } from 'vitest/config';
import { NwiseKitReporter } from '../../../../src/reporter/index.js';

const maxParameters = process.env['NWISE_KIT_MAX_PARAMETERS'];

export default defineConfig({
  test: {
    include: ['**/*.fixture.ts'],
    pool: 'forks',
    reporters: [
      'default',
      new NwiseKitReporter({
        outputDir: process.env['NWISE_KIT_OUT'] ?? 'out',
        ...(maxParameters === undefined
          ? {}
          : { limits: { maxParameters: Number(maxParameters) } }),
      }),
    ],
  },
});
