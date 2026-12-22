/** One area's messages: the English column must have exactly the Portuguese column's keys. */
export function defineMessages<T extends Record<string, string>>(ptBR: T, en: { [K in keyof T]: string }) {
  return { "pt-BR": ptBR, en };
}
