// Resolve only after the transaction commits, including writes from other tabs.
function openLocalDatabase() {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open('meganhg26-invoice-organizer', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('receipts', { keyPath: 'id' });
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

export async function openLocalStore(onChange) {
    const database = await openLocalDatabase();
    const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('invoice-organizer-changes') : null;

    function transact(mode, action) {
        return new Promise((resolve, reject) => {
            const tx = database.transaction('receipts', mode);
            const result = action(tx.objectStore('receipts'));
            tx.oncomplete = () => resolve(result?.result);
            tx.onabort = tx.onerror = () => reject(tx.error || new Error('帳本讀寫失敗'));
        });
    }

    async function reload() {
        onChange(await transact('readonly', store => store.getAll()));
    }

    async function write(action) {
        await transact('readwrite', action);
        channel?.postMessage('changed');
        await reload();
    }

    await reload();
    const refresh = () => reload().catch(error => console.error('重新讀取帳本失敗', error));
    if (channel) channel.onmessage = refresh;
    window.addEventListener('focus', refresh);
    return {
        save: receipt => write(store => store.add({ ...receipt, id: crypto.randomUUID() })),
        remove: id => write(store => store.delete(id)),
        samples: receipts => write(store => {
            for (const receipt of receipts) store.put({ ...receipt, id: 'sample-' + receipt.invoiceNo });
        })
    };
}

// Keep the original Firestore path for installations that already supply Firebase configuration.
export async function openCloudStore(config, appId, onChange, onError) {
    const [{ initializeApp }, authSDK, firestore] = await Promise.all([
        import('https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js'),
        import('https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js'),
        import('https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js')
    ]);
    const app = initializeApp(config);
    const auth = authSDK.getAuth(app);
    const login = window.__initial_auth_token
        ? await authSDK.signInWithCustomToken(auth, window.__initial_auth_token)
        : await authSDK.signInAnonymously(auth);
    const db = firestore.getFirestore(app);
    const collection = firestore.collection(db, 'artifacts', appId, 'users', login.user.uid, 'receipts');
    firestore.onSnapshot(collection, snapshot => {
        onChange(snapshot.docs.map(doc => ({ ...doc.data(), id: doc.id })));
    }, onError);
    return {
        uid: login.user.uid,
        save: receipt => firestore.addDoc(collection, receipt),
        remove: id => firestore.deleteDoc(firestore.doc(collection, id)),
        samples: async receipts => {
            const batch = firestore.writeBatch(db);
            for (const receipt of receipts) {
                batch.set(firestore.doc(collection, 'sample-' + receipt.invoiceNo), receipt);
            }
            await batch.commit();
        }
    };
}
