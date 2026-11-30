-- Role split: database side.
-- Applied to project llthxerupgdhzniaatix on 2026-11-24 as migration
-- `role_split_policy_indexes`. Safe to run again.
--
-- The role rules themselves were already in place (see docs/role-split.md for
-- the table of who may do what, and docs/checks/role-split-check.sql for the
-- check that proves it against the live database). No table, column, role or
-- policy was renamed or replaced. What was missing was an index on the two
-- columns those rules filter on.

-- "A customer sees only their own orders": orders_customer_select_own, and the
-- EXISTS checks in order_items_customer_select and deliveries_customer_own.
create index if not exists orders_customer_id_idx on public.orders (customer_id);

-- "A rider sees only deliveries assigned to them": deliveries_rider_assigned
-- and the rider_runs view.
create index if not exists deliveries_rider_id_idx on public.deliveries (rider_id);

-- To undo:
--   drop index if exists public.orders_customer_id_idx;
--   drop index if exists public.deliveries_rider_id_idx;
