export const fmt = (n: number): string => n.toLocaleString('pt-BR');

export function errorText(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}
