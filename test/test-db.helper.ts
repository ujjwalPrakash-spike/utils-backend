export function resolveTestDatabaseName(): string {
  const dbName = process.env.POSTGRES_TEST_DB ?? 'dockstation_test';
  assertTestDatabase(dbName);
  return dbName;
}

export function assertTestDatabase(dbName: string | undefined): void {
  if (!dbName || !dbName.endsWith('_test')) {
    throw new Error(
      `Refusing to clean or reseed non-test database "${dbName ?? ''}". Expected a *_test database.`,
    );
  }
}
