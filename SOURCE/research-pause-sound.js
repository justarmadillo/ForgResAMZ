chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (message?.cmd !== "forgerPlayPauseSound" || sender.id !== chrome.runtime.id || sender.tab) return false;
    async function play() {
        const context = new AudioContext();
        let timeout;
        try {
            await Promise.race([context.resume(), new Promise((_, reject) => {
                timeout = setTimeout(() => reject(new Error("Audio output unavailable")), 2000);
            })]);
            const tone = context.createOscillator();
            const volume = context.createGain();
            tone.connect(volume).connect(context.destination);
            const start = context.currentTime;
            tone.frequency.setValueAtTime(784, start);
            tone.frequency.setValueAtTime(523, start + 0.2);
            volume.gain.setValueAtTime(0.12, start);
            volume.gain.exponentialRampToValueAtTime(0.001, start + 0.55);
            const ended = new Promise(resolve => { tone.onended = resolve; });
            tone.start(start);
            tone.stop(start + 0.56);
            await ended;
        } finally {
            clearTimeout(timeout);
            await context.close();
        }
    }
    play().then(() => reply(true), () => reply(false));
    return true;
});
