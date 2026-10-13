//! Translate caption lines with an installed Opus-MT model, one per argument.
//!
//! ```text
//! cargo run --release -p nova-translate --example translate_lines -- \
//!     <models/opus> <source> <target> "line one" "line two"
//! ```

use std::path::PathBuf;

use nova_core::intelligence::{TranslateBatch, Translator};
use nova_translate::MarianTranslator;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [root, source, target, lines @ ..] = args.as_slice() else {
        eprintln!("usage: translate_lines <models/opus> <source> <target> <line>...");
        std::process::exit(2);
    };
    let dir = PathBuf::from(root).join(format!("opus-mt-{source}-{target}"));
    let translator = MarianTranslator::load(&dir, source, target).expect("model");
    let out = translator
        .translate(TranslateBatch {
            source,
            target,
            context: &[],
            segments: lines,
        })
        .expect("translation");
    for (line, translated) in lines.iter().zip(out) {
        println!("{line}\n  → {translated}");
    }
}
