export const loadLineActs = () =>
  import('./LineActs').then((module) => module.LineActs)
