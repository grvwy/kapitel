"""Generate original synthetic media. No private or copyrighted books are used."""
import base64
import os
from pathlib import Path
import subprocess
import sys
import zipfile

root = Path(sys.argv[1])
root.mkdir(parents=True, exist_ok=True)
book = root / "Audiobooks" / "The Quiet Hours"
book.mkdir(parents=True, exist_ok=True)
for number, frequency in [(1, 220), (2, 330)]:
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i",
                    f"sine=frequency={frequency}:duration=24", "-af", "volume=0.03", "-c:a", "libmp3lame",
                    "-metadata", "album=The Quiet Hours", "-metadata", "artist=Ellis Rowan",
                    "-metadata", f"track={number}", str(book / f"Part {number}.mp3")], check=True)
(book / "metadata.opf").write_text("<metadata><title>The Quiet Hours</title><creator>Ellis Rowan</creator><description>An original synthetic audiobook for testing a quieter kind of listening.</description><date>2026</date></metadata>")

chaptered = root / "Audiobooks" / "A Field Guide to Elsewhere"
chaptered.mkdir(parents=True, exist_ok=True)
chapters = Path("/tmp/kapitel-chapters.txt")
chapters.write_text(";FFMETADATA1\ntitle=A Field Guide to Elsewhere\nartist=June Wilder\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=12000\ntitle=Leaving\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=12000\nEND=24000\ntitle=Arriving\n")
subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=24",
                "-i", str(chapters), "-map_metadata", "1", "-map_chapters", "1", "-af", "volume=0.03", "-c:a", "aac",
                str(chaptered / "book.m4b")], check=True)

for number, (title, author) in enumerate([
    ("The Art of Noticing", "Wren Adler"), ("Letters from the Garden", "Ada Finch"),
    ("A Map of Small Things", "Noah Wells"), ("The Long Way Home", "Mira Lane"),
    ("On Ordinary Days", "Robin Vale"), ("The Shape of Silence", "Kit Moss"),
]):
    folder = root / "Ebooks" / title
    folder.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(folder / "book.epub", "w") as archive:
        archive.writestr("mimetype", "application/epub+zip")
        archive.writestr("META-INF/container.xml", '<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>')
        extra_manifest = ('<item id="second" href="text/second%20chapter.xhtml" media-type="application/xhtml+xml"/>'
                          '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>'
                          '<item id="picture" href="art/pixel.png" media-type="image/png"/>') if number == 0 else ''
        extra_spine = '<itemref idref="second"/>' if number == 0 else ''
        archive.writestr("OEBPS/content.opf", f'<package><metadata><title>{title}</title><creator>{author}</creator><date>2026</date></metadata><manifest><item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/>{extra_manifest}</manifest><spine><itemref idref="chapter"/>{extra_spine}</spine></package>')
        extra_markup = ''
        if number == 0:
            archive.writestr("OEBPS/nav.xhtml", '<html><body><nav epub:type="toc"><ol><li><a href="chapter.xhtml">Observation</a></li><li><a href="text/second%20chapter.xhtml#arrivals">Small discoveries</a></li></ol></nav></body></html>')
            archive.writestr("OEBPS/text/second chapter.xhtml", '<html><body><h1 id="arrivals">Small discoveries</h1><p>A second chapter to test crossing a chapter boundary.</p></body></html>')
            archive.writestr("OEBPS/art/pixel.png", base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII='))
            sections = ''.join(f'<p>Entry {index}. ' + 'A small observation from the original reading fixture. ' * 5 + '</p>' for index in range(1, 35))
            extra_markup = ('<p><a href="text/second%20chapter.xhtml#arrivals">Jump to Small discoveries</a></p>'
                            '<img src="art/pixel.png" width="1" height="1" alt="A synthetic illustration"/>'
                            '<img src="https://example.invalid/reader-fixture.png" alt="External fixture"/>'
                            '<script>/* This source must stay inert. */</script>' + sections)
        archive.writestr("OEBPS/chapter.xhtml", f'<html xmlns="http://www.w3.org/1999/xhtml"><body><h1>{title}</h1><p>Original synthetic test fixture {number}.</p>{extra_markup}</body></html>')

for directory, _, files in os.walk(root):
    os.chmod(directory, 0o755)
    for name in files:
        os.chmod(Path(directory) / name, 0o644)
print("Generated 2 synthetic audiobooks and 6 ebooks")
