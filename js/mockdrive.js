function cloneBytes(bytes) {
  if (!bytes) return new Uint8Array();
  return bytes instanceof Uint8Array ? new Uint8Array(bytes) : new Uint8Array(bytes);
}

function nextId(state) {
  state.seq += 1;
  return `mock-${state.seq}`;
}

export function createMockDrive(seed = {}) {
  const state = {
    seq: Number(seed.seq) || 0,
    files: new Map(),
    failNext: seed.failNext || "",
    offline: Boolean(seed.offline),
    picked: seed.picked || [],
    pickedFolder: seed.pickedFolder || null,
    deleted: [],
  };

  function remember(file) {
    state.files.set(file.id, file);
    return file;
  }

  for (const file of seed.files || []) {
    remember({
      id: file.id,
      name: file.name,
      mimeType: file.mimeType || "application/octet-stream",
      parents: [...(file.parents || [])],
      bytes: cloneBytes(file.bytes),
      appProperties: { ...(file.appProperties || {}) },
      trashed: Boolean(file.trashed),
      ownedByApp: file.ownedByApp !== false,
      writable: file.writable !== false,
    });
    const n = Number(String(file.id).replace(/\D/g, ""));
    if (n > state.seq) state.seq = n;
  }

  function checkReady() {
    if (state.offline) throw new Error("Gather is offline. Class data stays on this device until the connection returns.");
    if (state.failNext) {
      const message = state.failNext;
      state.failNext = "";
      const error = new Error(message);
      error.code = "drive-failed";
      throw error;
    }
  }

  function visible(file) {
    return file && !file.trashed;
  }

  const api = {
    kind: "mock",
    state,
    snapshot() {
      return {
        seq: state.seq,
        files: [...state.files.values()].map((file) => ({
          ...file,
          parents: [...file.parents],
          bytes: [...file.bytes],
          appProperties: { ...file.appProperties },
        })),
        deleted: [...state.deleted],
      };
    },
    setOffline(value) {
      state.offline = Boolean(value);
    },
    failNext(message) {
      state.failNext = message || "The backup could not be saved.";
    },
    setPicked(files) {
      state.picked = files || [];
    },
    setPickedFolder(folder) {
      state.pickedFolder = folder;
    },
    createFolder(name, parentId = "root", appProperties = {}) {
      checkReady();
      return remember({
        id: nextId(state),
        name,
        mimeType: "application/vnd.google-apps.folder",
        parents: [parentId],
        bytes: new Uint8Array(),
        appProperties: { ...appProperties },
        trashed: false,
        ownedByApp: true,
        writable: true,
      });
    },
    createFile({ name, parentId, bytes, mimeType, appProperties = {}, writable = true, ownedByApp = true }) {
      checkReady();
      return remember({
        id: nextId(state),
        name,
        mimeType: mimeType || "application/octet-stream",
        parents: [parentId],
        bytes: cloneBytes(bytes),
        appProperties: { ...appProperties },
        trashed: false,
        ownedByApp,
        writable,
      });
    },
    async getFile(id) {
      checkReady();
      const file = state.files.get(id);
      if (!visible(file)) return null;
      return { ...file, parents: [...file.parents], appProperties: { ...file.appProperties } };
    },
    async listChildren(folderId) {
      checkReady();
      return [...state.files.values()]
        .filter((file) => visible(file) && file.parents.includes(folderId))
        .map((file) => ({
          id: file.id,
          name: file.name,
          mimeType: file.mimeType,
          parents: [...file.parents],
          appProperties: { ...file.appProperties },
          writable: file.writable,
          ownedByApp: file.ownedByApp,
        }));
    },
    async findFolderByName(name) {
      checkReady();
      const file = [...state.files.values()].find((item) => visible(item) && item.mimeType === "application/vnd.google-apps.folder" && item.name === name && item.ownedByApp);
      return file ? { id: file.id, name: file.name } : null;
    },
    async downloadBytes(id) {
      checkReady();
      const file = state.files.get(id);
      if (!visible(file)) throw new Error("The class files could not be read.");
      return cloneBytes(file.bytes);
    },
    async downloadText(id) {
      const bytes = await api.downloadBytes(id);
      return new TextDecoder().decode(bytes);
    },
    async uploadBytes({ fileId = "", folderId, name, bytes, mimeType, appProperties = {} }) {
      checkReady();
      if (fileId) {
        const existing = state.files.get(fileId);
        if (!visible(existing)) throw new Error("The class file could not be saved.");
        if (!existing.writable) throw new Error("That Drive file cannot be updated.");
        existing.name = name || existing.name;
        existing.bytes = cloneBytes(bytes);
        existing.mimeType = mimeType || existing.mimeType;
        existing.appProperties = { ...existing.appProperties, ...appProperties };
        existing.revision = (existing.revision || 1) + 1;
        return { id: existing.id, name: existing.name, parents: [...existing.parents], writable: existing.writable };
      }
      const created = api.createFile({ name, parentId: folderId, bytes, mimeType, appProperties });
      created.revision = 1;
      return { id: created.id, name: created.name, parents: [...created.parents], writable: true };
    },
    async trashFile(id) {
      checkReady();
      const file = state.files.get(id);
      if (!file) return false;
      file.trashed = true;
      state.deleted.push(id);
      return true;
    },
    async pickClassFiles() {
      checkReady();
      return [...state.picked];
    },
    async pickFolder() {
      checkReady();
      return state.pickedFolder;
    },
    folderTreeIntact(folderId) {
      const folder = state.files.get(folderId);
      return Boolean(folder && !folder.trashed);
    },
  };

  return api;
}

export function seedLegacyClassFolder(drive, { folderName = "Gather", className, course, csv, media = {} }) {
  const gather = drive.createFolder(folderName, "root");
  const classFolder = drive.createFolder(className, gather.id, { gather: "class-folder", courseId: course.id });
  const images = drive.createFolder("images", classFolder.id);
  const voices = drive.createFolder("voice memos", classFolder.id);
  drive.createFile({
    name: "class.csv",
    parentId: classFolder.id,
    bytes: new TextEncoder().encode(csv),
    mimeType: "text/csv",
  });
  for (const [path, bytes] of Object.entries(media)) {
    const directory = path.startsWith("voice memos/") ? voices : images;
    drive.createFile({
      name: path.split("/").pop(),
      parentId: directory.id,
      bytes,
      mimeType: path.startsWith("voice memos/") ? "audio/webm" : "image/jpeg",
    });
  }
  return { gather, classFolder, images, voices };
}
