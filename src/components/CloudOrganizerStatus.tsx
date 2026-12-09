import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { OrganizerDialog } from "./OrganizerDialog";
import { useCollection } from "../state/Collection";
import { hasOrganizerData } from "../state/cloudProtocol";
import { readOrganizerStorage } from "../state/organizerBackup";
import { duas } from "../data/duas";
import "./account.css";

const migrationOwnerKey = "ijabah.organizer.migration-owner";

const messages = {
  loading: "Loading your saved du’as…",
  saved: "Your du’as are saved to your account.",
  offline: "Showing your last saved account copy on this device.",
  syncing: "Saving your du’as to your account…",
  "load-error": "We couldn’t load your saved du’as. Please try again.",
  "write-error": "Changes are saved on this device and will sync when the connection returns.",
  conflict: "Another device changed your organizer. Export your changes before loading the newer account copy.",
};

export function CloudOrganizerStatus() {
  const { cloud } = useCollection();
  const { pathname } = useLocation();
  const inAuthFlow = ["/login", "/signup", "/forgot-password", "/auth/callback", "/account/password"].includes(pathname);
  return cloud?.owner ? <OrganizerStatus key={cloud.owner} cloud={cloud} offerAllowed={!inAuthFlow} /> : null;
}

type Cloud = NonNullable<ReturnType<typeof useCollection>["cloud"]>;

function OrganizerStatus({ cloud, offerAllowed }: { cloud: Cloud; offerAllowed: boolean }) {
  const dismissKey = `ijabah.organizer.migration-dismissed.${cloud.owner}`;
  const [declined, setDeclined] = useState(() => {
    try { return sessionStorage.getItem(dismissKey) === "1"; } catch { return false; }
  });
  const [importedData, setImportedData] = useState<typeof cloud.data | null>(null);
  const importSucceeded = cloud.state === "saved" && cloud.data === importedData;
  useEffect(() => {
    if (!importSucceeded) return;
    const timer = window.setTimeout(() => setImportedData(null), 6000);
    return () => window.clearTimeout(timer);
  }, [importSucceeded]);
  const [problem, setProblem] = useState("");
  const [guest] = useState(() => {
    try {
      const owner = localStorage.getItem(migrationOwnerKey);
      if (owner && owner !== cloud.owner) return null;
    } catch { return null; }
    return readOrganizerStorage(() => localStorage, duas);
  });
  const showOffer = offerAllowed && !declined && cloud.canImport &&
    guest?.status === "ready" && hasOrganizerData(guest.data);

  function dismiss() {
    setDeclined(true);
    try { sessionStorage.setItem(dismissKey, "1"); } catch { /* Dismiss for this visit. */ }
  }

  function importGuest() {
    if (!showOffer || guest?.status !== "ready" || !cloud.owner) return;
    setProblem("");
    const latest = readOrganizerStorage(() => localStorage, duas);
    if (latest.status !== "ready" || latest.raw !== guest.raw) {
      setProblem("Browser data changed since this offer opened. Reload to review the current copy.");
      return;
    }
    try {
      const previous = localStorage.getItem(migrationOwnerKey);
      if (previous && previous !== cloud.owner) {
        setProblem("This browser organizer was already assigned to another account.");
        return;
      }
      localStorage.setItem(migrationOwnerKey, cloud.owner);
      if (cloud.importGuest(latest.data)) {
        setImportedData(latest.data);
      } else {
        if (!previous) localStorage.removeItem(migrationOwnerKey);
        setProblem("Your account already has changes. Your original du’as are still on this device.");
      }
    } catch {
      setProblem("Browser storage is unavailable. Export your guest organizer before trying again.");
    }
  }

  return <>
    {(cloud.state !== "saved" || importSucceeded) && <aside className="cloud-organizer" aria-label="Saved du’as">
    <p role="status">{cloud.state === 'write-error' && !cloud.durable ? 'Changes are still in this tab. Export a backup before closing it.' : messages[cloud.state]}</p>
    {cloud.state === "write-error" && <button className="underlined" onClick={cloud.retry}>Retry sync</button>}
    {(cloud.state === "load-error" || cloud.state === "conflict" || cloud.state === "offline") && <button className="underlined" onClick={() => {
      if (!cloud.hasPending || window.confirm("Load the account copy and discard the unsynced changes on this device?")) cloud.reload();
    }}>{cloud.state === "conflict" ? "Load account copy" : "Retry loading"}</button>}
    {cloud.hasPending && <p><Link to="/my-duas#organizer-backup-heading">Export a recovery backup</Link></p>}
    </aside>}
    {showOffer && <OrganizerDialog title="Bring your du’as with you." onClose={dismiss}>
      <div className="account-migration">
        <p>Save your du’as, collections, schedules, routines, and routine history from this device to your account. Your original copy stays here.</p>
        <div className="account-actions">
          <button className="account-action" type="button" onClick={importGuest}>Save my du’as</button>
          <button className="account-action account-action-secondary" type="button" onClick={dismiss}>Maybe later</button>
        </div>
        {problem && <p className="account-notice account-notice-error" role="alert">{problem}</p>}
      </div>
    </OrganizerDialog>}
  </>;
}
