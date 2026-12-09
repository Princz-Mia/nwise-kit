import type { Inputs } from '../coverage/inputs.js';
import { prepareMatrix, prepareModel } from '../coverage/inputs.js';
import type { Limits } from '../model/limits.js';
import { inFile, readJsonFile } from './files.js';

/**
 * Reads and validates a model file and, if given, a matrix file. Errors
 * name the file they come from. Without a matrix file the matrix is empty,
 * which is how a suite is built from scratch. `overrides` are the limits
 * given on the command line; the defaults apply to the rest.
 */
export function loadInputs(
  modelPath: string,
  casesPath: string | undefined,
  overrides: Partial<Limits> = {},
): Inputs {
  const { model, limits } = inFile(modelPath, () =>
    prepareModel(readJsonFile(modelPath), overrides),
  );
  const matrix: unknown =
    casesPath === undefined
      ? { schemaVersion: 1, modelId: model.id, cases: [] }
      : readJsonFile(casesPath);
  const cases = inFile(casesPath ?? modelPath, () => prepareMatrix(model, matrix));
  return { model, cases, limits };
}
