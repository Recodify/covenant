let connection;

function database() {
  connection ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('conversation-organiser', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('profiles', { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }).catch(error => {
    connection = null;
    throw error;
  });
  return connection;
}

export async function loadProfiles() {
  const db = await database();
  return new Promise((resolve, reject) => {
    const request = db.transaction('profiles').objectStore('profiles').getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function saveProfile(profile) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('profiles', 'readwrite');
    transaction.oncomplete = resolve;
    transaction.onabort = () => reject(transaction.error || new Error('Local storage transaction aborted.'));
    transaction.objectStore('profiles').put(profile);
  });
}
