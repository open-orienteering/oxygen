import { useCallback, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { trpc } from "../lib/trpc";
import { LanguageSelector } from "../components/LanguageSelector";
import { UserChip } from "../components/UserChip";
import { uploadMapFileChunked } from "../lib/map-upload";
import { useCurrentUser } from "../context/CurrentUserContext";
import { LibraryControlsTab } from "./LibraryControlsTab";
import { LibraryGroupsTab } from "./LibraryGroupsTab";
import { LibraryClassesTab } from "./LibraryClassesTab";
import { LibraryTemplatesTab } from "./LibraryTemplatesTab";
import { UsersAdminPanel } from "../components/UsersAdminPanel";
import { MaintenancePanel } from "../components/MaintenancePanel";
import { EventorKeysPanel } from "../components/EventorKeysPanel";
import { HeightDataPanel } from "../components/HeightDataPanel";
import { NorthLinesBadge } from "../components/NorthLinesBadge";
import { ClubMapImportState } from "../components/ClubMapImportState";
import { ClubMapInterval } from "../components/ClubMapInterval";
import { isClubMapImportPending } from "../lib/club-map-import";

const CLUB_TABS = ["maps", "templates", "controls", "classes", "groups"] as const;
const ADMIN_TABS = ["users", "eventor", "terrain", "maintenance"] as const;

type SettingsTab = (typeof CLUB_TABS)[number] | (typeof ADMIN_TABS)[number];

const TAB_LABEL_KEYS = {
  maps: "tabMaps",
  templates: "tabTemplates",
  controls: "tabControls",
  classes: "tabClasses",
  groups: "tabGroups",
  users: "tabUsers",
  eventor: "tabEventor",
  terrain: "tabTerrain",
  maintenance: "tabMaintenance",
} as const satisfies Record<SettingsTab, string>;

function isSettingsTab(value: string | null): value is SettingsTab {
  return (
    value !== null &&
    ([...CLUB_TABS, ...ADMIN_TABS] as readonly string[]).includes(value)
  );
}

function formatScale(scale: number | null): string {
  if (scale == null || !Number.isFinite(scale)) return "";
  const rounded = Math.round(scale);
  return `1:${rounded.toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ")}`;
}

function formatBytes(n: number | null): string {
  if (n == null) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** A refused version delete in the library's words (`VERSION_NOT_LATEST`, `VERSION_NOT_PROMOTED`, `PATCH_PROMOTING`). */
function versionErrorText(message: string, t: TFunction<"library">): string {
  const code = /^(VERSION_[A-Z_]+|PATCH_PROMOTING)/.exec(message)?.[1];
  return (code ? t(`versionError_${code}`, { defaultValue: "" }) : "") || message;
}

export function SettingsPage() {
  const { t, i18n } = useTranslation("library");
  const { t: tr } = useTranslation("mapReview");
  const { user, authEnabled } = useCurrentUser();
  const utils = trpc.useUtils();
  const maps = trpc.clubMap.list.useQuery(undefined, {
    // An import that outlived the upload's hold finishes in the background.
    refetchInterval: (query) =>
      query.state.data?.some(
        (row) => row.version == null && isClubMapImportPending(row.importJob),
      )
        ? 2000
        : false,
  });
  const addFromSource = trpc.clubMap.addFromSource.useMutation({
    onSuccess: () => void utils.clubMap.list.invalidate(),
  });
  const rename = trpc.clubMap.rename.useMutation({
    onSuccess: () => void utils.clubMap.list.invalidate(),
  });
  const remove = trpc.clubMap.remove.useMutation({
    onSuccess: () => {
      setPendingDelete(null);
      void utils.clubMap.list.invalidate();
    },
  });
  // The latest promoted version (docs/map-patches.md §5.6, answer 7); refusals are said in the dialog.
  const removeVersion = trpc.clubMap.removeVersion.useMutation({
    onSuccess: () => {
      setPendingVersionDelete(null);
      void utils.clubMap.list.invalidate();
    },
  });
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [pendingDelete, setPendingDelete] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const [pendingVersionDelete, setPendingVersionDelete] = useState<{
    id: string;
    versionId: string;
    name: string;
    seq: number;
  } | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  // True from the first chunk until the series exists (or the upload fails).
  const [uploading, setUploading] = useState(false);

  // Admin-only tabs are hidden rather than disabled, so a member never
  // sees a door they cannot open. Deep links to them fall back to maps.
  const canAdmin = !authEnabled || Boolean(user?.isAdmin);
  const visibleTabs: SettingsTab[] = canAdmin
    ? [...CLUB_TABS, ...ADMIN_TABS]
    : [...CLUB_TABS];

  const [searchParams, setSearchParams] = useSearchParams();
  const requested = searchParams.get("tab");
  const tab: SettingsTab =
    isSettingsTab(requested) && visibleTabs.includes(requested)
      ? requested
      : "maps";
  const setTab = (next: SettingsTab) => {
    setSearchParams(next === "maps" ? {} : { tab: next }, { replace: true });
  };

  const handleFile = useCallback(
    async (file: File) => {
      if (!file.name.toLowerCase().endsWith(".ocd")) return;
      setUploadError(null);
      setUploading(true);
      try {
        const { fileHash } = await uploadMapFileChunked(file);
        await addFromSource.mutateAsync({ fileHash, fileName: file.name });
      } catch (err) {
        setUploadError(err instanceof Error ? err.message : String(err));
      } finally {
        setUploading(false);
      }
    },
    [addFromSource],
  );

  /** Series-level (`createdBy`) and version-level (`uploadedBy`) owner checks, §6.5. */
  const canManageSource = (ownerId: string | null | undefined) => {
    if (!authEnabled) return true;
    if (!user) return false;
    return user.isAdmin || ownerId === user.id;
  };

  return (
    <div
      data-testid="settings-page"
      className="min-h-screen bg-gradient-to-br from-slate-50 to-blue-50 p-4"
    >
      <div className="max-w-5xl mx-auto">
        <div className="flex justify-end mb-2 items-center gap-3">
          <UserChip />
          <LanguageSelector />
        </div>
        <div className="flex items-center justify-between mb-6">
          <div>
            <h1 className="text-2xl font-bold text-slate-900">
              {t("settingsTitle")}
            </h1>
            <Link to="/" className="text-sm text-blue-600 hover:text-blue-800">
              {t("backToEvents")}
            </Link>
          </div>
        </div>

        <nav
          data-testid="library-tabs"
          className="flex flex-wrap gap-2 border-b border-slate-200 mb-6"
        >
          {visibleTabs.map((name) => (
            <button
              key={name}
              type="button"
              data-testid={`library-tab-${name}`}
              className={`px-3 py-2 text-sm font-medium border-b-2 cursor-pointer ${
                tab === name
                  ? "text-blue-700 border-blue-600"
                  : "text-slate-500 border-transparent hover:text-slate-700"
              }`}
              onClick={() => setTab(name)}
            >
              {t(TAB_LABEL_KEYS[name])}
            </button>
          ))}
        </nav>

        {tab === "users" ? (
          <UsersAdminPanel />
        ) : tab === "eventor" ? (
          <EventorKeysPanel />
        ) : tab === "terrain" ? (
          <HeightDataPanel />
        ) : tab === "maintenance" ? (
          <MaintenancePanel />
        ) : tab === "groups" ? (
          <LibraryGroupsTab />
        ) : tab === "classes" ? (
          <LibraryClassesTab />
        ) : tab === "controls" ? (
          <LibraryControlsTab />
        ) : tab === "templates" ? (
          <LibraryTemplatesTab />
        ) : (
          <>
            <p className="text-sm text-slate-600 mb-4">{t("mapsHelp")}</p>

            <div
              data-testid="library-dropzone"
              className={`border-2 border-dashed rounded-xl p-6 text-center mb-6 transition-colors ${
                dragOver
                  ? "border-blue-400 bg-blue-50"
                  : "border-slate-200 bg-white"
              }`}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                const file = e.dataTransfer.files[0];
                if (file) void handleFile(file);
              }}
            >
              <p className="text-sm text-slate-500 mb-2">{t("dropMapHere")}</p>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="px-3 py-1.5 text-sm bg-blue-600 text-white rounded-lg hover:bg-blue-700 cursor-pointer"
              >
                {t("uploadMap")}
              </button>
              <input
                ref={fileInputRef}
                data-testid="library-map-upload"
                type="file"
                accept=".ocd"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void handleFile(file);
                  e.target.value = "";
                }}
              />
              {uploading && (
                <div className="mt-2 text-xs text-blue-600">{t("uploading")}</div>
              )}
              {uploadError && (
                <div className="mt-2 text-xs text-red-600">{uploadError}</div>
              )}
            </div>

            {maps.data && maps.data.length === 0 && (
              <p className="text-sm text-slate-500 text-center py-8">
                {t("emptyMaps")}
              </p>
            )}

            <ul className="space-y-3">
              {(maps.data ?? []).map((row) => (
                <li
                  key={row.id}
                  data-testid={`library-map-card-${row.id}`}
                  className="bg-white rounded-xl border border-slate-200 p-4 flex gap-4"
                >
                  {row.previewUrl ? (
                    <img
                      src={row.previewUrl}
                      data-testid="club-map-preview"
                      alt=""
                      className="h-20 w-28 flex-none rounded border border-slate-200 object-contain bg-white"
                      onError={(event) => {
                        event.currentTarget.hidden = true;
                      }}
                    />
                  ) : (
                    <div className="h-20 w-28 flex-none" />
                  )}
                  <div className="min-w-0 flex-1">
                    {editingId === row.id ? (
                      <form
                        className="mb-2"
                        onSubmit={(e) => {
                          e.preventDefault();
                          if (!editName.trim()) return;
                          rename.mutate({ id: row.id, name: editName.trim() });
                          setEditingId(null);
                        }}
                      >
                        <input
                          data-testid="library-map-rename"
                          value={editName}
                          onChange={(e) => setEditName(e.target.value)}
                          className="w-full px-2 py-1 border border-slate-200 rounded text-sm"
                          autoFocus
                          onBlur={() => {
                            if (
                              editName.trim() &&
                              editName.trim() !== row.name
                            ) {
                              rename.mutate({
                                id: row.id,
                                name: editName.trim(),
                              });
                            }
                            setEditingId(null);
                          }}
                        />
                      </form>
                    ) : (
                      <button
                        type="button"
                        data-testid="library-map-name"
                        className="font-semibold text-slate-900 text-left cursor-pointer hover:text-blue-700"
                        onClick={() => {
                          setEditingId(row.id);
                          setEditName(row.name);
                        }}
                      >
                        {row.name}
                      </button>
                    )}
                    <div className="mt-1 text-xs text-slate-500 flex flex-wrap gap-x-3 gap-y-1">
                      {row.fileName && (
                        <span>
                          {t("fileName")}: {row.fileName}
                        </span>
                      )}
                      {row.sizeBytes != null && (
                        <span>
                          {t("size")}: {formatBytes(row.sizeBytes)}
                        </span>
                      )}
                      <span>
                        {t("scale")}: {formatScale(row.scale) || t("noScale")}
                      </span>
                      {authEnabled && (
                        <span>
                          {t("uploadedBy")}:{" "}
                          {row.uploader?.displayName ||
                            row.uploader?.email ||
                            t("unknownUploader")}
                        </span>
                      )}
                      <span>
                        {t("uploadedAt")}:{" "}
                        {new Date(row.uploadedAt).toLocaleString(i18n.language)}
                      </span>
                    </div>
                    {row.version && (
                      // The version and, for a promoted one, its label and corrections (docs/map-patches.md §5 answer 8).
                      <div
                        data-testid="library-map-version"
                        data-seq={row.version.seq}
                        data-corrections={row.version.corrections}
                        className="mt-1 text-xs text-slate-500 flex flex-wrap gap-x-3 gap-y-1"
                      >
                        <span>
                          {t("version", { seq: row.version.seq })}
                          {row.version.layers > 0 && row.version.label && (
                            <span data-testid="library-map-version-label">: {row.version.label}</span>
                          )}
                        </span>
                        {row.version.corrections > 0 && (
                          <span data-testid="library-map-corrections" className="text-purple-700">
                            {t("correctionsNote", { count: row.version.corrections })}
                          </span>
                        )}
                      </div>
                    )}
                    {row.version && <ClubMapInterval id={row.id} confirmedM={row.contourIntervalM} assumedM={row.assumedContourIntervalM} mayChange={row.mayChange} />}
                    {row.version == null && (
                      <ClubMapImportState
                        job={row.importJob}
                        className="mt-1 text-xs"
                      />
                    )}
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <NorthLinesBadge
                        stalenessDeg={row.meridianStalenessDeg}
                        compact
                      />
                      {row.meridianStalenessDeg == null && (
                        <span className="text-xs text-slate-400">
                          {t("northLinesNone")}
                        </span>
                      )}
                    </div>
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      {row.version && (
                        // Review is expected for club maps (06 §5.1, map-symbols.md §8.7).
                        <Link
                          to={`/settings/map-review/${row.version.documentHash}?clubMap=${row.id}`}
                          data-testid="library-map-review"
                          className="px-3 py-1 text-xs border border-slate-200 rounded-lg hover:bg-slate-50 text-slate-800"
                        >
                          {tr("openReview")}
                        </Link>
                      )}
                      {row.version && row.review && row.review.suggested > 0 && (
                        <span
                          data-testid="library-map-review-count"
                          data-count={row.review.suggested}
                          className="px-2 py-0.5 rounded-full text-xs font-medium bg-amber-100 text-amber-800"
                        >
                          {tr("toReview", { count: row.review.suggested })}
                        </span>
                      )}
                      {row.version && canManageSource(row.version.uploadedBy) && (
                        <button
                          type="button"
                          data-testid="library-map-download"
                          className="px-3 py-1 text-xs border border-slate-200 rounded-lg cursor-pointer hover:bg-slate-50"
                          onClick={async () => {
                            const file = await utils.clubMap.download.fetch({
                              id: row.id,
                            });
                            const bin = atob(file.fileDataBase64);
                            const bytes = new Uint8Array(bin.length);
                            for (let i = 0; i < bin.length; i++)
                              bytes[i] = bin.charCodeAt(i);
                            const href = URL.createObjectURL(new Blob([bytes]));
                            const a = document.createElement("a");
                            a.href = href;
                            a.download = file.fileName;
                            a.click();
                            URL.revokeObjectURL(href);
                          }}
                        >
                          {t("download")}
                        </button>
                      )}
                      {row.version && row.version.layers > 0 && canManageSource(row.version.uploadedBy) && (
                        <button
                          type="button"
                          data-testid="library-map-delete-version"
                          className="px-3 py-1 text-xs text-red-600 border border-red-100 rounded-lg cursor-pointer hover:bg-red-50"
                          onClick={() => {
                            removeVersion.reset();
                            setPendingVersionDelete({ id: row.id, versionId: row.version!.id, name: row.name, seq: row.version!.seq });
                          }}
                        >
                          {t("deleteVersion", { seq: row.version.seq })}
                        </button>
                      )}
                      {canManageSource(row.createdBy) && (
                        <button
                          type="button"
                          data-testid="library-map-delete"
                          className="px-3 py-1 text-xs text-red-600 border border-red-100 rounded-lg cursor-pointer hover:bg-red-50"
                          onClick={() =>
                            setPendingDelete({ id: row.id, name: row.name })
                          }
                        >
                          {t("delete")}
                        </button>
                      )}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>

      {pendingVersionDelete && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div
            data-testid="library-version-delete-confirm"
            className="bg-white rounded-xl p-6 max-w-sm w-full shadow-lg"
          >
            <h2 className="font-semibold text-slate-900 mb-2">
              {t("deleteVersionTitle", { seq: pendingVersionDelete.seq })}
            </h2>
            <p className="text-sm text-slate-600 mb-4">
              {t("deleteVersionBody", { name: pendingVersionDelete.name, seq: pendingVersionDelete.seq })}
            </p>
            {removeVersion.error && (
              <p data-testid="library-version-delete-error" className="text-sm text-red-700 mb-4">
                {versionErrorText(removeVersion.error.message, t)}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                className="px-3 py-1.5 text-sm border border-slate-200 rounded-lg cursor-pointer"
                onClick={() => setPendingVersionDelete(null)}
              >
                {t("cancel")}
              </button>
              <button
                type="button"
                data-testid="library-version-delete-confirm-btn"
                disabled={removeVersion.isPending}
                className="px-3 py-1.5 text-sm bg-red-600 text-white rounded-lg cursor-pointer disabled:opacity-50"
                onClick={() =>
                  removeVersion.mutate({ id: pendingVersionDelete.id, versionId: pendingVersionDelete.versionId })
                }
              >
                {t("confirmDeleteVersion")}
              </button>
            </div>
          </div>
        </div>
      )}

      {pendingDelete && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div
            data-testid="library-delete-confirm"
            className="bg-white rounded-xl p-6 max-w-sm w-full shadow-lg"
          >
            <h2 className="font-semibold text-slate-900 mb-2">
              {t("deleteTitle")}
            </h2>
            <p className="text-sm text-slate-600 mb-4">
              {t("deleteBody", { name: pendingDelete.name })}
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                className="px-3 py-1.5 text-sm border border-slate-200 rounded-lg cursor-pointer"
                onClick={() => setPendingDelete(null)}
              >
                {t("cancel")}
              </button>
              <button
                type="button"
                data-testid="library-delete-confirm-btn"
                className="px-3 py-1.5 text-sm bg-red-600 text-white rounded-lg cursor-pointer"
                onClick={() => remove.mutate({ id: pendingDelete.id })}
              >
                {t("confirmDelete")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
