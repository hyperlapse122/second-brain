/**
 * The container an instruction only names: once every picked name still in the text is taken out nothing is left, and
 * exactly one container was picked. Anything else is something to tell the model.
 */
export function namedContainerOnly<T extends { label: string }>(instruction: string, picked: readonly T[]): T | null {
  const named = picked.filter((container) => instruction.includes(container.label));
  const rest = named.reduce((text, container) => text.split(container.label).join(" "), instruction);
  return rest.trim() === "" && named.length === 1 ? named[0]! : null;
}
