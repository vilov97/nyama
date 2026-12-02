# Staff screens: layout, dark mode and search

Added 2026-12-02. Applies to the admin, manager, kitchen and rider screens.
The shop, the home page and the customer's account pages are unchanged and
always light.

## Dark mode

- Button in the staff header: **Dark mode** / **Light mode**.
- The choice is kept on that device and browser only (browser storage key
  `kwamaiko.theme`). It is not stored on the account, so a second phone starts
  light. Light is the default; the device's own dark setting is not followed.
- Customers are not offered the button, and a staff member who opens the shop
  sees it light while their choice stays stored.
- How it works: `src/lib/theme.ts` sets `data-theme="dark"` on the page while a
  staff screen is open. `src/index.css` then swaps the colour values (white,
  greys, red, amber, green). No screen has its own dark styles, so a new staff
  screen gets dark mode without extra work as long as it uses those colours.
- The yellow brand colour stays yellow with dark text on it. Map tiles are not
  darkened; they come from the map provider as pictures.

## Readability rules now applied

- Smallest text on a staff screen is 11.2 px (was 8.8 px in places).
- Grey text is at least `neutral-500` on white, which meets the 4.5:1 contrast
  level. `neutral-400` and `neutral-300` are not used for text.
- Cards, fields and buttons have rounded edges and the same padding, from the
  shared classes exported by `src/auth/PortalShell.tsx` (`Card`, `cardCls`,
  `fieldCls`, `thCls`, `tdCls`, `smallBtnCls`) and `src/admin/manager/ui.ts`.

## Search

- Admin page, **Users**: a "Search users" box filters the list as you type by
  name, phone, role or "active" / "switched off".
- Admin page, **Audit trail**: search box with a Search button. See
  `docs/audit-trail.md`.
- Dispatch already had a search box (customer, phone, address or rider).
