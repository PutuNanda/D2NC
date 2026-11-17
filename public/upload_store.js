(() => {
  const DB_NAME = "d2nc-audio-upload-queue";
  const STORE_NAME = "uploads";
  let databasePromise;

  function database() {
    if (!databasePromise) {
      databasePromise = new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, 1);
        request.onupgradeneeded = () => {
          if (!request.result.objectStoreNames.contains(STORE_NAME)) {
            request.result.createObjectStore(STORE_NAME, { keyPath: "id" });
          }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error("Could not open the upload queue."));
      });
    }
    return databasePromise;
  }

  async function transact(mode, action) {
    const db = await database();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, mode);
      const store = transaction.objectStore(STORE_NAME);
      let result;
      try { result = action(store); } catch (error) { reject(error); return; }
      transaction.oncomplete = () => resolve(result?.result);
      transaction.onerror = () => reject(transaction.error || result?.error || new Error("Upload queue update failed."));
      transaction.onabort = () => reject(transaction.error || new Error("Upload queue update was interrupted."));
    });
  }

  window.D2NCUploadStore = {
    all: () => transact("readonly", (store) => store.getAll()),
    put: (item) => transact("readwrite", (store) => store.put(item)),
    remove: (id) => transact("readwrite", (store) => store.delete(id)),
  };
})();
