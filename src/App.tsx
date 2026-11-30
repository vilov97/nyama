import { BrowserRouter, Link, Navigate, Route, Routes } from "react-router-dom";
import { AuthProvider } from "./auth/AuthProvider";
import { RequireAuth, RequireRole } from "./auth/RequireRole";
import { ROUTE_ACCESS } from "./auth/roles";
import { PageBoundary, lazyPage } from "./lib/lazyPage";
import HomePage from "./shop/HomePage";
import ShopPage from "./shop/ShopPage";
// Not lazy: it has to read the reset link out of the address on the very
// first render, before the Supabase client has tidied the address bar.
import ResetPasswordPage from "./account/ResetPasswordPage";

// Everything below is fetched only when its page is opened. The guards run
// first, so a page's code is not even requested by someone who may not see it.
const CheckoutPage = lazyPage(() => import("./shop/CheckoutPage"));
const CustomerApp = lazyPage(() => import("./shop/CustomerApp"));
const RiderApp = lazyPage(() => import("./rider/RiderApp"));
const KitchenApp = lazyPage(() => import("./kitchen/KitchenApp"));
const ManagerApp = lazyPage(() => import("./admin/ManagerApp"));
const AdminApp = lazyPage(() => import("./admin/AdminApp"));
const LoginPage = lazyPage(() => import("./account/LoginPage"));
const SignupPage = lazyPage(() => import("./account/SignupPage"));
const ForgotPasswordPage = lazyPage(() => import("./account/ForgotPasswordPage"));
const MfaEnrollPage = lazyPage(() => import("./account/MfaEnrollPage"));
const ForbiddenPage = lazyPage(() => import("./account/ForbiddenPage"));

/**
 * Route map. The code is split the same way (see docs/role-split.md):
 *
 *   shop/     /  /shop                 public, in the first download
 *             /checkout  /app          customer          (/orders → /app)
 *   rider/    /ride                    rider             (/rider → /ride)
 *   kitchen/  /kitchen                 kitchen and above
 *   admin/    /manager                 assistant manager, manager, admin
 *             /admin                   admin
 *   account/  /login                   customers' sign-in
 *             /staff/login             staff sign-in, not linked from the shop
 *             /signup /forgot-password /reset-password /mfa-enroll /403
 *
 * The guards are for people's convenience only. What each role can read and
 * change is decided by the database (RLS and the role checks in its functions).
 */
export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <PageBoundary>
          <Routes>
            <Route path="/" element={<HomePage />} />
            <Route path="/shop" element={<ShopPage />} />

            <Route path="/login" element={<LoginPage />} />
            <Route path="/staff/login" element={<LoginPage staff />} />
            <Route path="/signup" element={<SignupPage />} />
            <Route path="/forgot-password" element={<ForgotPasswordPage />} />
            <Route path="/reset-password" element={<ResetPasswordPage />} />
            <Route path="/403" element={<ForbiddenPage />} />
            <Route
              path="/mfa-enroll"
              element={
                <RequireAuth>
                  <MfaEnrollPage />
                </RequireAuth>
              }
            />

            <Route
              path="/checkout"
              element={
                <RequireRole allow={ROUTE_ACCESS["/checkout"]}>
                  <CheckoutPage />
                </RequireRole>
              }
            />
            {/* The old single-page order form. Keep the link working. */}
            <Route path="/app/new" element={<Navigate to="/shop" replace />} />
            <Route
              path="/app"
              element={
                <RequireRole allow={ROUTE_ACCESS["/app"]}>
                  <CustomerApp />
                </RequireRole>
              }
            />
            <Route path="/orders" element={<Navigate to="/app" replace />} />

            <Route
              path="/ride"
              element={
                <RequireRole allow={ROUTE_ACCESS["/ride"]}>
                  <RiderApp />
                </RequireRole>
              }
            />
            <Route path="/rider" element={<Navigate to="/ride" replace />} />
            <Route
              path="/kitchen"
              element={
                <RequireRole allow={ROUTE_ACCESS["/kitchen"]}>
                  <KitchenApp />
                </RequireRole>
              }
            />
            <Route
              path="/manager"
              element={
                <RequireRole allow={ROUTE_ACCESS["/manager"]}>
                  <ManagerApp />
                </RequireRole>
              }
            />
            <Route
              path="/admin"
              element={
                <RequireRole allow={ROUTE_ACCESS["/admin"]}>
                  <AdminApp />
                </RequireRole>
              }
            />
            <Route path="*" element={<NotFound />} />
          </Routes>
        </PageBoundary>
      </AuthProvider>
    </BrowserRouter>
  );
}

function NotFound() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-white px-4 text-center">
      <p className="mb-2 text-[0.6rem] font-bold uppercase tracking-[0.15em] text-neutral-400">
        404
      </p>
      <h1 className="mb-4 text-2xl font-light tracking-tighter text-neutral-900">
        This page doesn&apos;t exist
      </h1>
      <Link
        to="/"
        className="inline-block bg-[#ffe500] px-8 py-3 text-xs font-bold uppercase tracking-wider text-neutral-900 no-underline transition-all hover:bg-neutral-900 hover:text-white"
      >
        Back to home
      </Link>
    </div>
  );
}
