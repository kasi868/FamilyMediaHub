const completedListeners = new Set();

export const backupMediaEvents = {
  subscribeCompleted(listener) {
    if (typeof listener !== "function") {
      return () => {};
    }

    completedListeners.add(listener);
    return () => completedListeners.delete(listener);
  },

  emitCompleted(payload = {}) {
    completedListeners.forEach((listener) => {
      try {
        listener(payload);
      } catch {
        // Keep backup completion independent from UI refresh listeners.
      }
    });
  },
};
