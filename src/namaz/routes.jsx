/* eslint-disable react-refresh/only-export-components, react/prop-types */
import { Suspense, lazy } from "react";
import { Navigate } from "react-router-dom";
import { useNamaz } from "./context/NamazContext";
import PortalLayout from "./components/PortalLayout";
import { Spinner } from "./components/ui";

// Portal pages are code-split so the donation site does not download them.
const Today = lazy(() => import("./pages/Today"));
const Calendar = lazy(() => import("./pages/Calendar"));
const Tracker = lazy(() => import("./pages/Tracker"));
const Notifications = lazy(() => import("./pages/Notifications"));
const Inbox = lazy(() => import("./pages/Inbox"));
const JamaatRespond = lazy(() => import("./pages/JamaatRespond"));
const RuleAction = lazy(() => import("./pages/RuleAction"));
const Report = lazy(() => import("./pages/Report"));
const JamaatCalendar = lazy(() => import("./pages/JamaatCalendar"));
const Dashboard = lazy(() => import("./pages/Dashboard"));
const MyMosque = lazy(() => import("./pages/MyMosque"));
const AppPermissions = lazy(() => import("./pages/AppPermissions"));
const AppAuthReturn = lazy(() => import("./pages/AppAuthReturn"));
const Privacy = lazy(() => import("./pages/Privacy"));
const TelegramCallback = lazy(() => import("./pages/TelegramCallback"));
const AdminDashboard = lazy(() => import("./admin/AdminDashboard"));
const auth = (name) => lazy(() => import("./pages/Auth").then((m) => ({ default: m[name] })));
const Login = auth("NamazLogin");
const Register = auth("NamazRegister");
const Forgot = auth("NamazForgotPassword");
const Reset = auth("NamazResetPassword");
const Profile = auth("NamazProfile");

const S = ({ children }) => <Suspense fallback={<div className="py-16 text-center"><Spinner /></div>}>{children}</Suspense>;

/** Signed-in super admin only (role from the database, enforced again by RLS). */
function RequireAdmin({ children }) {
  const { ready, user, userLoaded, isAdmin } = useNamaz();
  if (!ready || (user && !userLoaded)) return <div className="py-16 text-center"><Spinner /></div>;
  if (!user) return <Navigate to="/namaz/login" replace />;
  if (!isAdmin) return <Navigate to="/namaz" replace />;
  return children;
}

export const namazRoute = {
  path: "namaz",
  // NamazProvider wraps the whole site (MainLayout), so the bell works on every page.
  element: <PortalLayout />,
  children: [
    { index: true, element: <S><Today /></S> },
    { path: "calendar", element: <S><Calendar /></S> },
    // The Qibla compass was removed; old links open the jamaat calendar instead.
    { path: "qibla", element: <Navigate to="/namaz/jamaat" replace /> },
    { path: "tracker", element: <S><Tracker /></S> },
    { path: "report", element: <S><Report /></S> },
    { path: "jamaat", element: <S><JamaatCalendar /></S> },
    { path: "dashboard", element: <S><Dashboard /></S> },
    { path: "my-mosque", element: <S><MyMosque /></S> },
    // Location now lives on the Reminders page (district + mosque); old links still work.
    { path: "settings", element: <Navigate to="/namaz/notifications" replace /> },
    { path: "notifications", element: <S><Notifications /></S> },
    // Android app: permission dashboard, and the return page of the browser Google sign-in.
    { path: "permissions", element: <S><AppPermissions /></S> },
    { path: "app-auth", element: <S><AppAuthReturn /></S> },
    { path: "privacy", element: <S><Privacy /></S> },
    { path: "inbox", element: <S><Inbox /></S> },
    { path: "inbox/:id", element: <S><Inbox /></S> },
    { path: "respond", element: <S><JamaatRespond /></S> },
    { path: "action", element: <S><RuleAction /></S> },
    { path: "telegram/callback", element: <S><TelegramCallback /></S> },
    { path: "login", element: <S><Login /></S> },
    { path: "register", element: <S><Register /></S> },
    { path: "forgot-password", element: <S><Forgot /></S> },
    { path: "reset-password", element: <S><Reset /></S> },
    { path: "profile", element: <S><Profile /></S> },
    { path: "admin/*", element: <RequireAdmin><S><AdminDashboard /></S></RequireAdmin> },
  ],
};
