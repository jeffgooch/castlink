// The window's icon as plain pixels, so the program needs no picture library of its own.
fn main() {
    println!("cargo:rerun-if-changed=../tv/logo.png");
    println!("cargo:rerun-if-env-changed=CASTLINK_SITE");
    let mut picture = png::Decoder::new(std::io::BufReader::new(std::fs::File::open("../tv/logo.png").unwrap()));
    picture.set_transformations(png::Transformations::normalize_to_color8() | png::Transformations::ALPHA);
    let mut reader = picture.read_info().unwrap();
    let mut pixels = vec![0; reader.output_buffer_size().unwrap()];
    let info = reader.next_frame(&mut pixels).unwrap();
    assert_eq!((info.width, info.height, info.color_type), (130, 130, png::ColorType::Rgba));
    std::fs::write(std::path::Path::new(&std::env::var("OUT_DIR").unwrap()).join("icon.rgba"), pixels).unwrap();
}
