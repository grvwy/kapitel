use crate::metadata::{epub_package, read_limited};
use anyhow::{Context, bail, ensure};
use quick_xml::{XmlVersion, events::Event};
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, fs::File};
use url::Url;
use zip::ZipArchive;

const MAX_CHAPTER_BYTES: u64 = 2 * 1024 * 1024;
pub(crate) const MAX_IMAGE_BYTES: u64 = 8 * 1024 * 1024;
const MAX_PATH_BYTES: usize = 3072;

#[derive(Serialize, Deserialize)]
pub(crate) struct Manifest {
    pub chapters: Vec<String>,
    navigation: Option<Document>,
}

#[derive(Serialize, Deserialize)]
struct Document {
    path: String,
    markup: String,
}

struct ManifestItem {
    path: String,
    content_type: String,
}

struct Package {
    archive: ZipArchive<File>,
    chapters: Vec<String>,
    images: HashMap<String, String>,
    navigation_path: Option<String>,
}

fn archive_path(base: &Url, href: &str) -> Option<String> {
    let url = base.join(href).ok()?;
    if url.scheme() != base.scheme()
        || url.host() != base.host()
        || url.port() != base.port()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return None;
    }
    let mut path = String::new();
    for segment in url.path_segments()? {
        let decoded = percent_encoding::percent_decode_str(segment)
            .decode_utf8()
            .ok()?;
        if decoded.is_empty()
            || matches!(decoded.as_ref(), "." | "..")
            || decoded.contains(['/', '\\'])
            || decoded.chars().any(char::is_control)
        {
            return None;
        }
        if !path.is_empty() {
            path.push('/');
        }
        path.push_str(&decoded);
    }
    (path.len() <= MAX_PATH_BYTES).then_some(path)
}

fn open_package(file: File) -> anyhow::Result<Package> {
    let (archive, package_path, bytes) = epub_package(file)?;
    let mut base = Url::parse("https://epub.invalid/")?;
    base.path_segments_mut()
        .map_err(|()| anyhow::anyhow!("Invalid EPUB base URL"))?
        .extend(package_path.split('/'));
    let mut reader = quick_xml::Reader::from_reader(bytes.as_slice());
    let mut items = HashMap::new();
    let mut images = HashMap::new();
    let mut order = Vec::new();
    let mut navigation_path = None;
    loop {
        match reader.read_event()? {
            Event::DocType(_) => bail!("XML document types are not allowed"),
            Event::Start(element) | Event::Empty(element) => {
                let name = element.local_name();
                if !matches!(name.as_ref(), "item" | "itemref") {
                    continue;
                }
                let mut attributes = HashMap::new();
                for attribute in element.attributes() {
                    let attribute = attribute?;
                    attributes.insert(
                        attribute.key.as_ref().to_owned(),
                        attribute.normalized_value(XmlVersion::Implicit1_0)?,
                    );
                }
                let value = |name: &str| attributes.get(name).map(|value| value.as_ref());
                if name.as_ref() == "itemref" {
                    if let Some(id) = value("idref") {
                        order.push(id.to_owned());
                    }
                } else if let (Some(id), Some(path), Some(content_type)) = (
                    value("id"),
                    value("href").and_then(|href| archive_path(&base, href)),
                    value("media-type"),
                ) {
                    if matches!(
                        content_type,
                        "image/jpeg" | "image/png" | "image/gif" | "image/webp"
                    ) {
                        images.insert(path.clone(), content_type.to_owned());
                    }
                    if content_type == "application/xhtml+xml"
                        && value("properties")
                            .is_some_and(|value| value.split_whitespace().any(|part| part == "nav"))
                    {
                        navigation_path = Some(path.clone());
                    }
                    items.insert(
                        id.to_owned(),
                        ManifestItem {
                            path,
                            content_type: content_type.to_owned(),
                        },
                    );
                }
                ensure!(
                    order.len() <= 4096 && items.len() <= 4096,
                    "EPUB has too many items"
                );
            }
            Event::Eof => break,
            _ => {}
        }
    }
    let chapters: Vec<_> = order
        .iter()
        .filter_map(|id| items.get(id))
        .filter(|item| item.content_type == "application/xhtml+xml")
        .map(|item| item.path.clone())
        .collect();
    ensure!(!chapters.is_empty(), "EPUB has no supported chapters");
    Ok(Package {
        archive,
        chapters,
        images,
        navigation_path,
    })
}

fn markup(archive: &mut ZipArchive<File>, path: &str, limit_bytes: u64) -> anyhow::Result<String> {
    let bytes = read_limited(archive.by_name(path)?, limit_bytes)?;
    let (bytes, little_endian) = if let Some(bytes) = bytes.strip_prefix(&[0xff, 0xfe]) {
        (bytes, true)
    } else if let Some(bytes) = bytes.strip_prefix(&[0xfe, 0xff]) {
        (bytes, false)
    } else {
        return Ok(String::from_utf8(bytes)?);
    };
    let (pairs, remainder) = bytes.as_chunks::<2>();
    ensure!(remainder.is_empty(), "Incomplete UTF-16 character");
    let characters: Vec<_> = if little_endian {
        pairs.iter().copied().map(u16::from_le_bytes).collect()
    } else {
        pairs.iter().copied().map(u16::from_be_bytes).collect()
    };
    Ok(String::from_utf16(&characters)?)
}

pub fn inspect(file: File, arguments: &[String]) -> anyhow::Result<Vec<u8>> {
    let Package {
        mut archive,
        chapters,
        images,
        navigation_path,
    } = open_package(file)?;
    match arguments.first().map(String::as_str) {
        Some("manifest") => {
            let navigation = navigation_path.and_then(|path| {
                let markup = markup(&mut archive, &path, 256 * 1024).ok()?;
                Some(Document { path, markup })
            });
            Ok(serde_json::to_vec(&Manifest {
                chapters,
                navigation,
            })?)
        }
        Some("chapter") => {
            let index: usize = arguments.get(1).context("Missing chapter index")?.parse()?;
            let path = chapters.get(index).context("Chapter does not exist")?;
            Ok(serde_json::to_vec(&markup(
                &mut archive,
                path,
                MAX_CHAPTER_BYTES,
            )?)?)
        }
        Some("image") => {
            let path = arguments.get(1).context("Missing image path")?;
            let expected_type = images.get(path).context("Image is not in the manifest")?;
            let bytes = read_limited(archive.by_name(path)?, MAX_IMAGE_BYTES)?;
            ensure!(
                image_content_type(&bytes) == Some(expected_type),
                "Invalid EPUB image"
            );
            Ok(bytes)
        }
        _ => bail!("Choose manifest, chapter or image"),
    }
}

pub(crate) fn image_content_type(bytes: &[u8]) -> Option<&'static str> {
    match image::guess_format(bytes).ok()? {
        image::ImageFormat::Jpeg => Some("image/jpeg"),
        image::ImageFormat::Png => Some("image/png"),
        image::ImageFormat::Gif => Some("image/gif"),
        image::ImageFormat::WebP => Some("image/webp"),
        _ => None,
    }
}
