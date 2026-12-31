/**
 * The saved first tips whose end this page has said to their reader, by request
 * id (shell/savedTip.ts). An older word of one ("saved") does not bring it back,
 * and nothing is said of it again.
 *
 * The page tells the server so, once. That word can be lost, and the server then
 * still stops each new press for the same choice. The engine reads this set and
 * tells it again with the next press that is stopped so
 * (components/payments/PaymentsEngine.tsx). In this page's memory alone, and in
 * a part of its own: shell/savedTip.ts loads late.
 */
export const saidSavedTips = new Set<string>()
