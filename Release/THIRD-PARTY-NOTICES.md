# Avisos de terceros — Borregos Performance

## FFmpeg (incluido en BorregosPerformance.exe)

La exportación de compilaciones de video y la reparación de grabaciones en vivo usan **FFmpeg 9.0.2**
(compilación estática para Windows x86-64 distribuida por el proyecto *imageio-ffmpeg* 0.8.2).

- Licencia: **GNU General Public License v3** (la compilación incluye libx264 y libvpx).
  Texto completo: https://www.gnu.org/licenses/gpl-3.0.html
- Código fuente de FFmpeg: https://ffmpeg.org/download.html (versión 9.0.2)
- Origen del binario: https://pypi.org/project/imageio-ffmpeg/0.8.2/ (archivo `imageio_ffmpeg-0.8.2-py3-none-win_amd64.whl`)
- FFmpeg se ejecuta como programa independiente (proceso aparte); la aplicación no enlaza su código.
  Se extrae la primera vez que se necesita en `<carpeta de datos>\tools\ffmpeg-9.0.2.exe`.
- Si prefieres usar tu propia copia de FFmpeg, define la variable de entorno `FFMPEG_PATH`
  o elimina la copia extraída y coloca `ffmpeg.exe` en el PATH.

FFmpeg es una marca de Fabrice Bellard, creador del proyecto FFmpeg.
