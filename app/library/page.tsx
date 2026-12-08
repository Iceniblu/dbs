"use client";

import AuthGate from "@/components/AuthGate";
import LibraryPage from "@/components/dbs/library/LibraryPage";

export default function Page() {
  return <AuthGate wide app="dbs">{(session) => <LibraryPage email={session.user.email} />}</AuthGate>;
}
