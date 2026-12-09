fn main() {
    if let Err(error) = vulkara_pty::client::run_cli() {
        eprintln!("error: {error:#}");
        std::process::exit(1);
    }
}
