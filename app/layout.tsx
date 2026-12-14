import type { Metadata, Viewport } from "next";
import Link from "next/link";
import { logout } from "@/app/actions";
import { currentUser } from "@/lib/session";
import "./globals.css";

export const metadata: Metadata = {
  title: "Procurement Agent",
  description: "Finds, analyzes and prepares government supply bids. Nothing is sent, bid, bought or paid without the owner's approval.",
};

export const viewport: Viewport = { width: "device-width", initialScale: 1 };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const user = await currentUser().catch(() => null);
  return (
    <html lang="en">
      <body>
        <header className="site">
          <div className="wrap">
            <Link href="/" className="brand">
              PROCUREMENT AGENT
            </Link>
            {user && (
              <nav>
                <Link href="/">Opportunities</Link>
                <Link href="/approvals">Approvals</Link>
                <Link href="/activity">Activity</Link>
                <Link href="/settings">Settings</Link>
              </nav>
            )}
            <span className="spacer" />
            {user && (
              <form action={logout}>
                <button className="small">Log out</button>
              </form>
            )}
          </div>
        </header>
        <main>
          <div className="wrap">{children}</div>
        </main>
        <footer className="site">
          <div className="wrap">
            AI extraction and scores are aids, not facts. Check every requirement against the official documents before bidding.
          </div>
        </footer>
      </body>
    </html>
  );
}
