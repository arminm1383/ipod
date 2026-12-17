// Disabled builds execute only the original operation, with no clocks or allocations.
pub fn measure<T>(name: &str, operation: impl FnOnce() -> T) -> T {
    #[cfg(feature = "load-test")]
    let started = std::time::Instant::now();
    let result = operation();
    #[cfg(feature = "load-test")]
    RECORD.with(|record| {
        if let Some(record) = record.borrow_mut().as_mut() {
            *record.entry(name.to_owned()).or_default() += started.elapsed().as_secs_f64() * 1000.0;
        }
    });
    #[cfg(not(feature = "load-test"))]
    let _ = name;
    result
}

#[cfg(feature = "load-test")]
thread_local! {
    static RECORD: std::cell::RefCell<Option<std::collections::BTreeMap<String, f64>>> = const { std::cell::RefCell::new(None) };
}

#[cfg(feature = "load-test")]
pub fn start() {
    RECORD.with(|record| *record.borrow_mut() = Some(Default::default()));
}

#[cfg(feature = "load-test")]
pub fn finish() -> std::collections::BTreeMap<String, f64> {
    RECORD.with(|record| record.borrow_mut().take().unwrap_or_default())
}
