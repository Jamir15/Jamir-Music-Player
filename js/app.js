"use strict";

const elements = {
  addButton: document.querySelector("#add-files-button"),
  audio: document.querySelector("#audio-player"),
  currentArtist: document.querySelector("#current-artist"),
  currentTitle: document.querySelector("#current-title"),
  dropHint: document.querySelector("#drop-hint"),
  dropZone: document.querySelector("#drop-zone"),
  elapsedTime: document.querySelector("#elapsed-time"),
  emptyState: document.querySelector("#empty-state"),
  filePicker: document.querySelector("#file-picker"),
  forwardButton: document.querySelector("#forward-button"),
  menuToggle: document.querySelector("#menu-toggle"),
  nextButton: document.querySelector("#next-button"),
  noResults: document.querySelector("#no-results"),
  playButton: document.querySelector("#play-button"),
  previousButton: document.querySelector("#previous-button"),
  progressSlider: document.querySelector("#progress-slider"),
  repeatButton: document.querySelector("#repeat-button"),
  rewindButton: document.querySelector("#rewind-button"),
  search: document.querySelector("#song-search"),
  shuffleButton: document.querySelector("#shuffle-button"),
  sidebar: document.querySelector("#sidebar"),
  songCount: document.querySelector("#song-count"),
  songList: document.querySelector("#song-list"),
  sortOrder: document.querySelector("#sort-order"),
  status: document.querySelector("#status-message"),
  tableWrap: document.querySelector("#table-wrap"),
  themeToggle: document.querySelector("#theme-toggle"),
  totalTime: document.querySelector("#total-time"),
};

const state = {
  currentId: null,
  failedIds: new Set(),
  history: [],
  isProcessing: false,
  nextId: 1,
  objectUrl: null,
  repeatAll: false,
  shuffle: false,
  shuffleRemaining: [],
  songs: [],
  sort: "added",
};

const collator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});
const themeStorageKey = "jamir-music-player-theme";
const seekStepSeconds = 10;
const restartThresholdSeconds = 3;
let statusTimer = 0;
let handledPlaybackFailureId = null;

function getPreferredTheme() {
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function setTheme(theme, savePreference) {
  document.documentElement.dataset.theme = theme;
  const nextTheme = theme === "dark" ? "light" : "dark";
  elements.themeToggle.setAttribute("aria-label", `Switch to ${nextTheme} mode`);
  elements.themeToggle.title = `Switch to ${nextTheme} mode`;
  elements.themeToggle.innerHTML = theme === "dark"
    ? '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"></circle><path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42"></path></svg>'
    : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.5 15.5A8.5 8.5 0 0 1 8.5 3.5 8.5 8.5 0 1 0 20.5 15.5Z"></path></svg>';

  if (!savePreference) {
    return;
  }

  try {
    window.localStorage.setItem(themeStorageKey, theme);
  } catch (error) {
    console.warn("Could not save the color theme preference.", error);
  }
}

function initializeTheme() {
  let savedTheme = null;
  try {
    savedTheme = window.localStorage.getItem(themeStorageKey);
  } catch (error) {
    console.warn("Could not read the saved color theme preference.", error);
  }

  const theme = savedTheme === "light" || savedTheme === "dark"
    ? savedTheme
    : getPreferredTheme();
  setTheme(theme, false);

  elements.themeToggle.addEventListener("click", () => {
    const activeTheme = document.documentElement.dataset.theme || getPreferredTheme();
    setTheme(activeTheme === "dark" ? "light" : "dark", true);
  });
}

function announce(message, kind = "info", clearAfter = 0) {
  window.clearTimeout(statusTimer);
  elements.status.textContent = message;
  elements.status.dataset.kind = kind;
  elements.status.setAttribute("aria-live", kind === "error" ? "assertive" : "polite");

  if (clearAfter > 0) {
    statusTimer = window.setTimeout(() => {
      elements.status.textContent = "";
      elements.status.dataset.kind = "info";
    }, clearAfter);
  }
}

function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) {
    return "0:00";
  }
  const wholeSeconds = Math.floor(seconds);
  const minutes = Math.floor(wholeSeconds / 60);
  const remainingSeconds = String(wholeSeconds % 60).padStart(2, "0");
  return `${minutes}:${remainingSeconds}`;
}

function normalizedText(value) {
  return value.trim().replace(/\s+/g, " ").toLocaleLowerCase();
}

function getFileTitle(file) {
  return file.name.replace(/\.mp3$/i, "").trim() || file.name;
}

function fileLooksLikeMp3(file) {
  return /\.mp3$/i.test(file.name)
    || file.type === "audio/mpeg"
    || file.type === "audio/mp3";
}

async function readSlice(file, start, end) {
  return new Uint8Array(await file.slice(start, end).arrayBuffer());
}

function readSynchsafeInteger(bytes, offset) {
  return ((bytes[offset] & 0x7f) << 21)
    | ((bytes[offset + 1] & 0x7f) << 14)
    | ((bytes[offset + 2] & 0x7f) << 7)
    | (bytes[offset + 3] & 0x7f);
}

function readBigEndianInteger(bytes, offset, length) {
  let result = 0;
  for (let index = 0; index < length; index += 1) {
    result = (result * 256) + bytes[offset + index];
  }
  return result;
}

function decodeTextFrame(bytes) {
  if (bytes.length < 2) {
    return "";
  }

  const encoding = bytes[0];
  const body = bytes.subarray(1);
  let label = "windows-1252";
  let payload = body;

  if (encoding === 1) {
    if (body[0] === 0xff && body[1] === 0xfe) {
      label = "utf-16le";
      payload = body.subarray(2);
    } else if (body[0] === 0xfe && body[1] === 0xff) {
      label = "utf-16be";
      payload = body.subarray(2);
    } else {
      label = "utf-16le";
    }
  } else if (encoding === 2) {
    label = "utf-16be";
  } else if (encoding === 3) {
    label = "utf-8";
  }

  try {
    return new TextDecoder(label).decode(payload).replace(/\u0000/g, " ").trim();
  } catch (error) {
    console.warn("Could not decode an MP3 metadata text frame.", error);
    return "";
  }
}

function removeUnsynchronization(bytes) {
  const output = new Uint8Array(bytes.length);
  let outputLength = 0;
  for (let index = 0; index < bytes.length; index += 1) {
    output[outputLength] = bytes[index];
    outputLength += 1;
    if (bytes[index] === 0xff && bytes[index + 1] === 0x00) {
      index += 1;
    }
  }
  return output.subarray(0, outputLength);
}

async function readId3v2(file) {
  if (file.size < 10) {
    return {};
  }

  const header = await readSlice(file, 0, 10);
  if (String.fromCharCode(...header.subarray(0, 3)) !== "ID3") {
    return {};
  }

  const version = header[3];
  if (version < 2 || version > 4) {
    return {};
  }

  const tagSize = readSynchsafeInteger(header, 6);
  const tagEnd = Math.min(file.size, 10 + tagSize);
  let offset = 10;
  const hasUnsynchronization = (header[5] & 0x80) !== 0;
  const hasExtendedHeader = (header[5] & 0x40) !== 0;

  if (hasExtendedHeader && version >= 3 && offset + 4 <= tagEnd) {
    const extendedSizeBytes = await readSlice(file, offset, offset + 4);
    const extendedSize = version === 4
      ? readSynchsafeInteger(extendedSizeBytes, 0)
      : readBigEndianInteger(extendedSizeBytes, 0, 4);
    offset += version === 4 ? extendedSize : 4 + extendedSize;
  }

  const headerLength = version === 2 ? 6 : 10;
  const tags = {};

  while (offset + headerLength <= tagEnd) {
    const frameHeader = await readSlice(file, offset, offset + headerLength);
    if (frameHeader[0] === 0) {
      break;
    }

    const frameId = String.fromCharCode(...frameHeader.subarray(0, version === 2 ? 3 : 4));
    const frameSize = version === 2
      ? readBigEndianInteger(frameHeader, 3, 3)
      : version === 4
        ? readSynchsafeInteger(frameHeader, 4)
        : readBigEndianInteger(frameHeader, 4, 4);
    const bodyStart = offset + headerLength;
    const bodyEnd = bodyStart + frameSize;
    if (!frameSize || bodyEnd > tagEnd) {
      break;
    }

    const targetKey = ({
      TIT2: "title",
      TPE1: "artist",
      TALB: "album",
      TT2: "title",
      TP1: "artist",
      TAL: "album",
    })[frameId];
    const isCompressedOrEncrypted = version >= 3 && (frameHeader[9] & 0x0c) !== 0;

    if (targetKey && !tags[targetKey] && !isCompressedOrEncrypted && frameSize <= 65536) {
      let frameBytes = await readSlice(file, bodyStart, bodyEnd);
      if (hasUnsynchronization) {
        frameBytes = removeUnsynchronization(frameBytes);
      }
      tags[targetKey] = decodeTextFrame(frameBytes);
    }

    offset = bodyEnd;
  }

  return tags;
}

async function readId3v1(file) {
  if (file.size < 128) {
    return {};
  }

  const bytes = await readSlice(file, file.size - 128, file.size);
  if (String.fromCharCode(...bytes.subarray(0, 3)) !== "TAG") {
    return {};
  }

  const decodeField = (start, length) => {
    return new TextDecoder("windows-1252")
      .decode(bytes.subarray(start, start + length))
      .replace(/\u0000/g, "")
      .trim();
  };

  return {
    title: decodeField(3, 30),
    artist: decodeField(33, 30),
    album: decodeField(63, 30),
  };
}

async function readMetadata(file) {
  const tags = await readId3v2(file);
  if (!tags.title || !tags.artist || !tags.album) {
    const legacyTags = await readId3v1(file);
    return {
      title: tags.title || legacyTags.title || "",
      artist: tags.artist || legacyTags.artist || "",
      album: tags.album || legacyTags.album || "",
    };
  }
  return tags;
}

function getSongDuplicateKeys(song) {
  const keys = [
    `file:${normalizedText(song.file.name)}:${song.file.size}:${song.file.lastModified}`,
  ];

  if (song.metadataTitle) {
    keys.push(
      `tags:${normalizedText(song.metadataTitle)}:${normalizedText(song.artist)}:${song.file.size}`,
    );
  }
  return keys;
}

function findDuplicate(song) {
  const incomingKeys = new Set(getSongDuplicateKeys(song));
  return state.songs.find((existingSong) => (
    getSongDuplicateKeys(existingSong).some((key) => incomingKeys.has(key))
  ));
}

function getOrderedSongs() {
  const songs = state.songs.slice();
  if (state.sort === "title-asc") {
    songs.sort((left, right) => collator.compare(left.title, right.title));
  } else if (state.sort === "title-desc") {
    songs.sort((left, right) => collator.compare(right.title, left.title));
  }
  return songs;
}

function getVisibleSongs() {
  const query = normalizedText(elements.search.value);
  return getOrderedSongs().filter((song) => normalizedText(song.title).includes(query));
}

function updateLibraryControls() {
  const count = state.songs.length;
  elements.songCount.textContent = `${count} ${count === 1 ? "song" : "songs"}`;
  elements.emptyState.hidden = count > 0;
  elements.tableWrap.hidden = count === 0;
  elements.dropHint.hidden = count > 0;
  elements.search.disabled = count === 0;
  elements.sortOrder.disabled = count === 0;
  elements.shuffleButton.disabled = count === 0;
  elements.repeatButton.disabled = count === 0;
  elements.playButton.disabled = count === 0;
  elements.nextButton.disabled = count === 0;
  elements.previousButton.disabled = count === 0;
  elements.rewindButton.disabled = count === 0;
  elements.forwardButton.disabled = count === 0;
  elements.sortOrder.value = state.sort;
}

function renderSongList() {
  const songs = getVisibleSongs();
  const fragment = document.createDocumentFragment();

  for (const song of songs) {
    const row = document.createElement("tr");
    row.className = "song-row";
    row.dataset.songId = String(song.id);
    if (song.id === state.currentId) {
      row.setAttribute("aria-current", "true");
    }

    const titleCell = document.createElement("td");
    const playSongButton = document.createElement("button");
    playSongButton.className = "song-title-button";
    playSongButton.type = "button";
    playSongButton.dataset.playSongId = String(song.id);
    playSongButton.setAttribute(
      "aria-label",
      `Play ${song.title}${song.artist ? ` by ${song.artist}` : ""}`,
    );

    const indicator = document.createElement("span");
    indicator.className = "track-indicator";
    indicator.setAttribute("aria-hidden", "true");
    indicator.textContent = song.id === state.currentId ? "♪" : "";

    const titleCopy = document.createElement("span");
    titleCopy.className = "song-title-copy";
    const title = document.createElement("span");
    title.className = "song-title";
    title.textContent = song.title;
    titleCopy.append(title);
    playSongButton.append(indicator, titleCopy);
    titleCell.append(playSongButton);

    const artistCell = document.createElement("td");
    artistCell.className = "artist-cell";
    artistCell.textContent = song.artist || "Unknown artist";

    row.append(titleCell, artistCell);
    fragment.append(row);
  }

  elements.songList.replaceChildren(fragment);
  elements.noResults.hidden = state.songs.length === 0 || songs.length > 0;
}

function renderCurrentSong() {
  const song = state.songs.find((item) => item.id === state.currentId);
  elements.currentTitle.textContent = song ? song.title : "Nothing playing";
  elements.currentArtist.textContent = song
    ? song.artist || "Unknown artist"
    : "Choose a song from your library";
  elements.playButton.classList.toggle("is-playing", !elements.audio.paused);
  elements.playButton.setAttribute("aria-label", elements.audio.paused ? "Play" : "Pause");
  elements.shuffleButton.setAttribute("aria-pressed", String(state.shuffle));
  elements.shuffleButton.setAttribute(
    "aria-label",
    state.shuffle ? "Turn shuffle off" : "Turn shuffle on",
  );
  elements.repeatButton.setAttribute("aria-pressed", String(state.repeatAll));
  elements.repeatButton.setAttribute(
    "aria-label",
    state.repeatAll ? "Turn repeat all off" : "Turn repeat all on",
  );
  renderSongList();
  updateProgress();
  updateMediaSession(song);
}

function render() {
  updateLibraryControls();
  renderCurrentSong();
}

function updateProgress() {
  const duration = Number.isFinite(elements.audio.duration) ? elements.audio.duration : 0;
  const currentTime = Number.isFinite(elements.audio.currentTime) ? elements.audio.currentTime : 0;
  elements.elapsedTime.textContent = formatTime(currentTime);
  elements.totalTime.textContent = formatTime(duration);
  elements.progressSlider.disabled = !state.currentId || duration <= 0;
  elements.progressSlider.value = duration > 0
    ? String(Math.round((currentTime / duration) * 1000))
    : "0";
  elements.progressSlider.setAttribute(
    "aria-valuetext",
    `${formatTime(currentTime)} of ${formatTime(duration)}`,
  );
}

function updateMediaSession(song) {
  if (!("mediaSession" in navigator)) {
    return;
  }

  try {
    if (song && "MediaMetadata" in window) {
      navigator.mediaSession.metadata = new window.MediaMetadata({
        title: song.title,
        artist: song.artist || "Unknown artist",
      });
    } else {
      navigator.mediaSession.metadata = null;
    }
  } catch (error) {
    console.warn("Could not update browser media metadata.", error);
  }
}

function installMediaSessionHandlers() {
  if (!("mediaSession" in navigator)) {
    return;
  }

  const handlers = {
    play: () => startCurrentPlayback(),
    pause: () => elements.audio.pause(),
    nexttrack: () => advanceTrack(false),
    previoustrack: () => goToPreviousTrack(),
  };

  for (const [action, handler] of Object.entries(handlers)) {
    try {
      navigator.mediaSession.setActionHandler(action, handler);
    } catch (error) {
      console.warn(`Media action "${action}" is not supported.`, error);
    }
  }
}

function shuffleInPlace(items) {
  for (let index = items.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    [items[index], items[swapIndex]] = [items[swapIndex], items[index]];
  }
  return items;
}

function initializeShufflePool() {
  const availableIds = state.songs
    .map((song) => song.id)
    .filter((id) => id !== state.currentId && !state.failedIds.has(id));
  state.shuffleRemaining = shuffleInPlace(availableIds);
}

function addToShufflePool(songId) {
  if (
    state.shuffle
    && songId !== state.currentId
    && !state.failedIds.has(songId)
    && !state.shuffleRemaining.includes(songId)
  ) {
    state.shuffleRemaining.push(songId);
  }
}

function currentSong() {
  return state.songs.find((song) => song.id === state.currentId) || null;
}

function revokeCurrentUrl() {
  if (state.objectUrl) {
    URL.revokeObjectURL(state.objectUrl);
    state.objectUrl = null;
  }
}

function beginSong(song, options = {}) {
  if (!song) {
    announce("There are no playable songs in the current selection.", "error", 7000);
    return;
  }

  const oldSong = currentSong();
  if (options.recordHistory !== false && oldSong && oldSong.id !== song.id) {
    state.history.push(oldSong.id);
  }
  state.failedIds.delete(song.id);
  state.shuffleRemaining = state.shuffleRemaining.filter((songId) => songId !== song.id);

  elements.audio.pause();
  revokeCurrentUrl();
  state.currentId = song.id;
  handledPlaybackFailureId = null;
  state.objectUrl = URL.createObjectURL(song.file);
  elements.audio.src = state.objectUrl;
  elements.audio.load();
  render();
  startCurrentPlayback(options.automatic === true);
}

function startCurrentPlayback(automatic = false) {
  if (!state.currentId) {
    const firstSong = getOrderedSongs()[0];
    if (firstSong) {
      beginSong(firstSong);
    }
    return;
  }

  if (!automatic) {
    state.failedIds.delete(state.currentId);
    handledPlaybackFailureId = null;
  }

  if (!elements.audio.src) {
    const song = currentSong();
    if (!song) {
      return;
    }
    state.objectUrl = URL.createObjectURL(song.file);
    elements.audio.src = state.objectUrl;
  }

  const songIdAtRequest = state.currentId;
  elements.audio.play().then(() => {
    renderCurrentSong();
  }).catch((error) => {
    if (songIdAtRequest !== state.currentId) {
      return;
    }
    if (error && error.name === "NotAllowedError") {
      announce("Your browser blocked playback. Press Play to start this song.", "error", 7000);
      renderCurrentSong();
      return;
    }
    handlePlaybackFailure(error, automatic);
  });
}

function sequentialNextId() {
  const orderedIds = getOrderedSongs().map((song) => song.id);
  if (orderedIds.length === 0) {
    return null;
  }

  const currentIndex = orderedIds.indexOf(state.currentId);
  const startIndex = currentIndex < 0 ? -1 : currentIndex;
  for (let offset = 1; offset <= orderedIds.length; offset += 1) {
    const candidateIndex = startIndex + offset;
    if (candidateIndex >= orderedIds.length && !state.repeatAll) {
      break;
    }
    const wrappedIndex = candidateIndex % orderedIds.length;
    const candidateId = orderedIds[wrappedIndex];
    if (!state.failedIds.has(candidateId)) {
      if (candidateId !== state.currentId || (state.repeatAll && orderedIds.length === 1)) {
        return candidateId;
      }
    }
  }
  return null;
}

function shuffledNextId() {
  while (state.shuffleRemaining.length > 0) {
    const candidateId = state.shuffleRemaining.shift();
    if (!state.failedIds.has(candidateId)) {
      return candidateId;
    }
  }

  if (!state.repeatAll) {
    return null;
  }

  initializeShufflePool();
  if (state.shuffleRemaining.length > 0) {
    return state.shuffleRemaining.shift();
  }

  const onlySong = state.songs.find((song) => !state.failedIds.has(song.id));
  return onlySong ? onlySong.id : null;
}

function advanceTrack(automatic, options = {}) {
  const nextId = state.shuffle ? shuffledNextId() : sequentialNextId();
  if (nextId === null) {
    elements.audio.pause();
    renderCurrentSong();
    if (automatic && !options.suppressEndNotice) {
      announce("You’ve reached the end of the song list.", "info", 5000);
    }
    return;
  }

  const nextSong = state.songs.find((song) => song.id === nextId);
  beginSong(nextSong, { automatic, recordHistory: true });
}

function goToPreviousTrack() {
  if (!state.currentId) {
    return;
  }

  if (elements.audio.currentTime > restartThresholdSeconds) {
    elements.audio.currentTime = 0;
    if (elements.audio.paused) {
      startCurrentPlayback();
    }
    return;
  }

  if (state.shuffle && state.history.length > 0) {
    const previousId = state.history.pop();
    const currentId = state.currentId;
    if (currentId && currentId !== previousId && !state.shuffleRemaining.includes(currentId)) {
      state.shuffleRemaining.unshift(currentId);
    }
    const previousSong = state.songs.find((song) => song.id === previousId);
    if (previousSong) {
      beginSong(previousSong, { recordHistory: false });
      return;
    }
  }

  const orderedIds = getOrderedSongs().map((song) => song.id);
  const currentIndex = orderedIds.indexOf(state.currentId);
  if (currentIndex > 0) {
    beginSong(state.songs.find((song) => song.id === orderedIds[currentIndex - 1]));
  } else if (state.repeatAll && orderedIds.length > 1) {
    beginSong(state.songs.find((song) => song.id === orderedIds[orderedIds.length - 1]));
  } else {
    elements.audio.currentTime = 0;
    if (elements.audio.paused) {
      startCurrentPlayback();
    }
  }
}

function getPlaybackErrorMessage(error) {
  const mediaError = elements.audio.error;
  if (mediaError) {
    switch (mediaError.code) {
      case 1:
        return "Playback was interrupted.";
      case 2:
        return "The browser could not read the audio data.";
      case 3:
        return "The audio data could not be decoded.";
      case 4:
        return "This MP3 format is not supported by the browser.";
      default:
        break;
    }
  }
  return error && error.message
    ? `Playback failed: ${error.message}`
    : "The browser could not play this file.";
}

function handlePlaybackFailure(error, automatic = true) {
  const failedSong = currentSong();
  if (!failedSong || handledPlaybackFailureId === failedSong.id) {
    return;
  }

  handledPlaybackFailureId = failedSong.id;
  state.failedIds.add(failedSong.id);
  announce(
    `${failedSong.title}: ${getPlaybackErrorMessage(error)} Skipping to the next playable song.`,
    "error",
    8000,
  );
  advanceTrack(automatic, { suppressEndNotice: true });
}

function addSong(file, metadata) {
  const metadataTitle = metadata.title || "";
  const song = {
    id: state.nextId,
    file,
    metadataTitle,
    title: metadataTitle || getFileTitle(file),
    artist: metadata.artist || "",
    album: metadata.album || "",
  };

  if (findDuplicate(song)) {
    return false;
  }

  state.nextId += 1;
  state.songs.push(song);
  addToShufflePool(song.id);
  render();
  return true;
}

function yieldToBrowser() {
  return new Promise((resolve) => window.setTimeout(resolve, 0));
}

async function processFiles(fileList) {
  if (state.isProcessing) {
    announce("Please wait for the current file selection to finish processing.", "error", 6000);
    return;
  }

  const files = Array.from(fileList);
  if (files.length === 0) {
    return;
  }

  const supportedFiles = files.filter(fileLooksLikeMp3);
  const unsupportedCount = files.length - supportedFiles.length;
  let addedCount = 0;
  let duplicateCount = 0;
  let metadataFallbackCount = 0;

  if (unsupportedCount > 0) {
    announce(
      `${unsupportedCount} unsupported file${unsupportedCount === 1 ? " was" : "s were"} skipped. MP3 files will continue loading.`,
      "error",
      7000,
    );
  }
  if (supportedFiles.length === 0) {
    if (unsupportedCount === 0) {
      announce("No files were selected.", "info", 5000);
    }
    return;
  }

  state.isProcessing = true;
  elements.addButton.disabled = true;
  elements.filePicker.disabled = true;

  for (let index = 0; index < supportedFiles.length; index += 1) {
    const file = supportedFiles[index];
    announce(`Reading song details (${index + 1} of ${supportedFiles.length})…`);

    let metadata = {};
    try {
      metadata = await readMetadata(file);
    } catch (error) {
      metadataFallbackCount += 1;
      console.warn(`Could not read metadata for "${file.name}".`, error);
    }

    if (addSong(file, metadata)) {
      addedCount += 1;
    } else {
      duplicateCount += 1;
    }
    await yieldToBrowser();
  }

  state.isProcessing = false;
  elements.addButton.disabled = false;
  elements.filePicker.disabled = false;

  const summary = [];
  if (addedCount > 0) {
    summary.push(`${addedCount} MP3 ${addedCount === 1 ? "song was" : "songs were"} added`);
  }
  if (unsupportedCount > 0) {
    summary.push(`${unsupportedCount} unsupported file${unsupportedCount === 1 ? " was" : "s were"} skipped`);
  }
  if (duplicateCount > 0) {
    summary.push(`${duplicateCount} likely duplicate${duplicateCount === 1 ? " was" : "s were"} skipped`);
  }
  if (metadataFallbackCount > 0) {
    summary.push(`metadata could not be read for ${metadataFallbackCount} file${metadataFallbackCount === 1 ? "" : "s"}; filenames are shown`);
  }
  if (summary.length > 0) {
    const hasFileErrors = unsupportedCount > 0 || metadataFallbackCount > 0;
    announce(
      `${summary.join(". ")}.`,
      hasFileErrors ? "error" : duplicateCount > 0 && addedCount === 0 ? "info" : "success",
      9000,
    );
  } else if (unsupportedCount > 0) {
    announce("No supported MP3 files were added.", "error", 7000);
  } else {
    announce("All selected songs were already in the current library.", "info", 7000);
  }
}

function handleFilePickerChange() {
  const files = Array.from(elements.filePicker.files || []);
  elements.filePicker.value = "";
  processFiles(files);
}

function isFileDrag(event) {
  return Array.from(event.dataTransfer.types || []).includes("Files");
}

function setupDragAndDrop() {
  elements.dropZone.addEventListener("dragenter", (event) => {
    if (isFileDrag(event)) {
      event.preventDefault();
      elements.dropZone.classList.add("is-dragging");
    }
  });
  elements.dropZone.addEventListener("dragover", (event) => {
    if (isFileDrag(event)) {
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
    }
  });
  elements.dropZone.addEventListener("dragleave", (event) => {
    if (!elements.dropZone.contains(event.relatedTarget)) {
      elements.dropZone.classList.remove("is-dragging");
    }
  });
  elements.dropZone.addEventListener("drop", (event) => {
    if (!isFileDrag(event)) {
      return;
    }
    event.preventDefault();
    elements.dropZone.classList.remove("is-dragging");
    processFiles(event.dataTransfer.files);
  });
}

function setupPlayerControls() {
  elements.addButton.addEventListener("click", () => elements.filePicker.click());
  elements.filePicker.addEventListener("change", handleFilePickerChange);

  elements.songList.addEventListener("click", (event) => {
    const button = event.target.closest("[data-play-song-id]");
    if (!button) {
      return;
    }
    const song = state.songs.find((item) => item.id === Number(button.dataset.playSongId));
    if (song) {
      beginSong(song);
    }
  });

  elements.search.addEventListener("input", renderSongList);
  elements.sortOrder.addEventListener("change", () => {
    state.sort = elements.sortOrder.value;
    if (state.shuffle) {
      state.shuffle = false;
      state.shuffleRemaining = [];
      announce("Shuffle turned off. Upcoming songs will follow the selected order.", "info", 5000);
    }
    render();
  });

  elements.playButton.addEventListener("click", () => {
    if (elements.audio.paused) {
      startCurrentPlayback();
    } else {
      elements.audio.pause();
    }
  });
  elements.nextButton.addEventListener("click", () => advanceTrack(false));
  elements.previousButton.addEventListener("click", goToPreviousTrack);
  elements.rewindButton.addEventListener("click", () => {
    if (state.currentId && Number.isFinite(elements.audio.currentTime)) {
      elements.audio.currentTime = Math.max(0, elements.audio.currentTime - seekStepSeconds);
    }
  });
  elements.forwardButton.addEventListener("click", () => {
    if (state.currentId && Number.isFinite(elements.audio.currentTime)) {
      const duration = Number.isFinite(elements.audio.duration) ? elements.audio.duration : Infinity;
      elements.audio.currentTime = Math.min(duration, elements.audio.currentTime + seekStepSeconds);
    }
  });

  elements.shuffleButton.addEventListener("click", () => {
    state.shuffle = !state.shuffle;
    if (state.shuffle) {
      initializeShufflePool();
    } else {
      state.shuffleRemaining = [];
    }
    renderCurrentSong();
  });
  elements.repeatButton.addEventListener("click", () => {
    state.repeatAll = !state.repeatAll;
    renderCurrentSong();
  });

  elements.progressSlider.addEventListener("input", () => {
    if (Number.isFinite(elements.audio.duration) && elements.audio.duration > 0) {
      elements.audio.currentTime = (Number(elements.progressSlider.value) / 1000) * elements.audio.duration;
      updateProgress();
    }
  });

  elements.audio.addEventListener("loadedmetadata", updateProgress);
  elements.audio.addEventListener("durationchange", updateProgress);
  elements.audio.addEventListener("timeupdate", updateProgress);
  elements.audio.addEventListener("play", renderCurrentSong);
  elements.audio.addEventListener("pause", renderCurrentSong);
  elements.audio.addEventListener("ended", () => advanceTrack(true));
  elements.audio.addEventListener("error", () => {
    if (
      state.objectUrl
      && elements.audio.currentSrc
      && elements.audio.currentSrc !== state.objectUrl
    ) {
      return;
    }
    handlePlaybackFailure(null, true);
  });

  elements.menuToggle.addEventListener("click", () => {
    const isOpen = elements.sidebar.classList.toggle("is-open");
    elements.menuToggle.setAttribute("aria-expanded", String(isOpen));
    elements.menuToggle.setAttribute("aria-label", isOpen ? "Close navigation" : "Open navigation");
  });
  elements.sidebar.addEventListener("click", (event) => {
    if (event.target.closest("a")) {
      elements.sidebar.classList.remove("is-open");
      elements.menuToggle.setAttribute("aria-expanded", "false");
      elements.menuToggle.setAttribute("aria-label", "Open navigation");
    }
  });

  window.addEventListener("beforeunload", revokeCurrentUrl);
  installMediaSessionHandlers();
}

initializeTheme();
setupPlayerControls();
setupDragAndDrop();
render();
