# AnyFlix

A Netflix-style desktop app for your own movie, series and anime folders. Posters and descriptions come from TMDB, your files stay on your PC.

## Features
- Home, Movies, Series, Anime and My List sections, plus search
- Continue Watching, watched tracking and resume
- Built-in player with a subtitle picker (reads `.srt` files, including inside `.zip`)
- 4K x265 files play directly; anything the player can't decode is converted on the fly with ffmpeg

## Run
```
npm install
npm start
```

## Build the Windows installer
```
npm run dist
```
The installer is written to `dist/`.

## Setup
On first launch open Settings, paste a free [TMDB](https://www.themoviedb.org/settings/api) API key and add your library folders.
