import { z } from 'zod';

export const calculationSchema = z
  .object({
    program: z
      .array(
        z.union([
          z.number(),
          z.array(z.number()).max(100),
          z.enum([
            'add',
            'subtract',
            'multiply',
            'divide',
            'min',
            'max',
            'sum',
            'mean',
            'round',
            'ceil',
            'floor',
            'days_between',
          ]),
          z
            .object({
              data: z.number().int().nonnegative(),
              path: z
                .array(z.union([z.string(), z.number().int().nonnegative()]))
                .max(8),
            })
            .strict(),
        ]),
      )
      .min(1)
      .max(80),
  })
  .strict();

/** Stack program evaluated over JSON values. The instruction set has no I/O or loops. */
export function calculate(
  program: z.infer<typeof calculationSchema>['program'],
  data: unknown[],
) {
  const stack: unknown[] = [];
  const numeric = (value: unknown): number => {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new Error('Expected a finite number.');
    }
    return value;
  };
  for (const instruction of program) {
    if (typeof instruction === 'number' || Array.isArray(instruction)) {
      stack.push(instruction);
      continue;
    }
    if (typeof instruction === 'object') {
      let value = data[instruction.data];
      for (const key of instruction.path) {
        value =
          value !== null &&
          typeof value === 'object' &&
          Object.hasOwn(value, key)
            ? (value as Record<string, unknown>)[key]
            : undefined;
      }
      if (value === undefined)
        throw new Error('Data path was not found in this run’s tool results.');
      stack.push(value);
      continue;
    }
    const operand = stack.pop();
    if (
      instruction === 'sum' ||
      instruction === 'mean' ||
      instruction === 'min' ||
      instruction === 'max'
    ) {
      if (
        !Array.isArray(operand) ||
        operand.length === 0 ||
        operand.length > 100
      ) {
        throw new Error('Expected an array of 1–100 numbers.');
      }
      const values = operand.map(numeric);
      const sum = values.reduce((total, value) => total + value, 0);
      stack.push(
        numeric(
          instruction === 'sum'
            ? sum
            : instruction === 'mean'
              ? sum / values.length
              : instruction === 'min'
                ? Math.min(...values)
                : Math.max(...values),
        ),
      );
      continue;
    }
    if (instruction === 'days_between') {
      const start = stack.pop();
      if (typeof start !== 'string' || typeof operand !== 'string')
        throw new Error('Expected two dates.');
      stack.push(
        numeric((Date.parse(operand) - Date.parse(start)) / 86_400_000),
      );
      continue;
    }
    const right = numeric(operand);
    if (
      instruction === 'round' ||
      instruction === 'ceil' ||
      instruction === 'floor'
    ) {
      stack.push(Math[instruction](right));
      continue;
    }
    const left = numeric(stack.pop());
    const result =
      instruction === 'add'
        ? left + right
        : instruction === 'subtract'
          ? left - right
          : instruction === 'multiply'
            ? left * right
            : left / right;
    stack.push(numeric(result));
  }
  if (stack.length !== 1)
    throw new Error('The program must leave exactly one result.');
  return { value: numeric(stack[0]) };
}
