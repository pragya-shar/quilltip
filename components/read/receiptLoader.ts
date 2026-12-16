export const loadReceipt = () =>
  import('./DockReceipt').then((module) => module.DockReceipt)
