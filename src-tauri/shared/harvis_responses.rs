use serde_json::{json, Value};

fn value_str<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value
        .get(key)?
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

pub fn normalize_status(raw: &str) -> &'static str {
    match raw.to_ascii_lowercase().as_str() {
        "success" | "succeeded" | "completed" | "complete" | "done" => "succeeded",
        "failed" | "failure" | "error" | "cancelled" | "canceled" | "incomplete"
        | "unsuccessful" => "failed",
        "queued" | "pending" | "submitted" => "pending",
        _ => "processing",
    }
}

pub fn media_url(value: &str) -> Option<String> {
    let value = value.trim().replace("&amp;", "&").replace("&#38;", "&");
    if value.starts_with("data:image/")
        || value.starts_with("data:audio/")
        || value.starts_with("data:video/")
    {
        return Some(value);
    }
    reqwest::Url::parse(&value)
        .ok()
        .filter(|url| {
            url.scheme() == "https" && url.username().is_empty() && url.password().is_none()
        })
        .map(|_| value)
}

pub fn extract_media(value: &Value, kind: &str) -> Option<String> {
    if let Some(items) = value.as_array() {
        return items.iter().find_map(|item| extract_media(item, kind));
    }
    let keys: &[&str] = match kind {
        "image" => &["image_url", "imageUrl", "cld2ImageUrl", "result_url", "url"],
        "music" => &[
            "audio_url",
            "audioUrl",
            "cld2AudioUrl",
            "mp3_url",
            "result_url",
            "url",
        ],
        _ => &["video_url", "videoUrl", "cld2VideoUrl", "result_url", "url"],
    };
    for key in keys {
        if let Some(url) = value_str(value, key).and_then(media_url) {
            return Some(url);
        }
    }
    if let Some(text) = value_str(value, "text") {
        let tag = match kind {
            "image" => "img",
            "music" => "audio",
            _ => "video",
        };
        let pattern = format!(r#"(?i)<{tag}\b[^>]*\bsrc\s*=\s*["']([^"']+)["']"#);
        if let Some(url) = regex::Regex::new(&pattern)
            .ok()?
            .captures(text)
            .and_then(|c| media_url(&c[1]))
        {
            return Some(url);
        }
    }
    for key in ["output", "content", "data", "items", "artifacts"] {
        if let Some(url) = value.get(key).and_then(|item| extract_media(item, kind)) {
            return Some(url);
        }
    }
    None
}

pub fn reported_progress(response: &Value) -> Option<u8> {
    [
        "progress",
        "progress_percent",
        "progressPercent",
        "percent_complete",
        "percentComplete",
    ]
    .into_iter()
    .find_map(|key| {
        let value = response.get(key)?;
        let (number, has_percent_sign) = if let Some(text) = value.as_str() {
            let text = text.trim();
            match text.strip_suffix('%') {
                Some(raw) => (raw.trim_end().parse::<f64>().ok()?, true),
                None => (text.parse::<f64>().ok()?, false),
            }
        } else {
            (value.as_f64()?, false)
        };
        if !number.is_finite() || number < 0.0 {
            return None;
        }
        // Only unqualified progress can express a fraction rather than a percentage.
        let percent = if key == "progress" && !has_percent_sign && number > 0.0 && number < 1.0 {
            number * 100.0
        } else {
            number
        };
        Some(percent.clamp(0.0, 100.0).round() as u8)
    })
    .or_else(|| response.get("data").and_then(reported_progress))
    .or_else(|| response.get("metadata").and_then(reported_progress))
}

fn valid_task_id(value: &str) -> bool {
    value.starts_with("task_")
        && (6..=160).contains(&value.len())
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

#[allow(dead_code)]
pub fn task_progress_id(response: &Value, response_id: &str) -> Option<String> {
    if let Some(meta_id) = response
        .pointer("/metadata/task_id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|id| valid_task_id(id))
    {
        return Some(meta_id.to_string());
    }
    response_id
        .trim()
        .strip_prefix("resp_")
        .map(|rest| format!("task_{rest}"))
        .filter(|id| valid_task_id(id))
}

pub fn task_result(response: &Value, kind: &str, task_id: &str) -> Value {
    let data = response
        .get("data")
        .filter(|v| v.is_object())
        .unwrap_or(response);
    let mut status = normalize_status(
        value_str(response, "status")
            .or_else(|| value_str(data, "status"))
            .unwrap_or(""),
    );
    let result_url = extract_media(response, kind);
    let mut error = response
        .pointer("/error/message")
        .and_then(Value::as_str)
        .or_else(|| data.pointer("/error/message").and_then(Value::as_str))
        .unwrap_or("")
        .to_string();
    if status == "succeeded" && result_url.is_none() {
        status = "failed";
        error =
            "渠道已结束任务，但没有返回可用成品；请联系管理员检查任务结果（无需重复提交）".into();
    }
    let progress = reported_progress(response);
    json!({ "kind": kind, "task_id": task_id, "job_id": task_id, "status": status,
        "progress": progress, "result_url": result_url, "error_message": error })
}

fn image_dimensions(request: &Value) -> Result<(u64, u64), String> {
    match (request.get("outputWidth"), request.get("outputHeight")) {
        (Some(width), Some(height)) => width
            .as_u64()
            .zip(height.as_u64())
            .filter(|(w, h)| (1..=8192).contains(w) && (1..=8192).contains(h))
            .ok_or_else(|| "图片宽度和高度须为 1 至 8192 之间的整数像素".into()),
        (None, None) => match request.get("canvasPreset") {
            None => Ok((1024, 1024)),
            Some(preset) => match preset.as_str() {
                Some("television") => Ok((1536, 864)),
                Some("vertical") => Ok((864, 1536)),
                Some("store-poster") => Ok((1680, 2368)),
                Some("phone-fullscreen") => Ok((3824, 1760)),
                Some("custom") => Err("自定义比例需要填写宽度和高度".into()),
                _ => Err("不支持的图片画布预设".into()),
            },
        },
        _ => Err("图片宽度和高度必须同时填写".into()),
    }
}

fn image_size(model: &str, request: &Value) -> Result<String, String> {
    let (width, height) = image_dimensions(request)?;
    let size = format!("{width}x{height}");
    let model_id = model
        .rsplit("::")
        .next()
        .unwrap_or(model)
        .to_ascii_lowercase();
    let requirement = match model_id.as_str() {
        "gpt-image-2"
        | "gpt-image-2-2026-04-21"
        | "gpt-image-2.5-sunburst"
        | "gpt-image-2.5-sunburst-2026-09-08"
        | "gpt-image-2.5-flare"
        | "gpt-image-2.5-flare-2026-09-08"
        | "gpt-image-2.6-sunburst"
        | "gpt-image-2.6-flare" => {
            let longest = width.max(height);
            if width % 16 != 0
                || height % 16 != 0
                || longest > 3840
                || longest > 3 * width.min(height)
                || !(655_360..=8_294_400).contains(&(width * height))
            {
                Some("宽高须为 16 的倍数，最长边不超过 3840 像素，长短边比例不超过 3:1，总像素数须在 655,360 至 8,294,400 之间")
            } else {
                None
            }
        }
        "gpt-image-1" | "gpt-image-1-mini" | "gpt-image-1.5" => {
            if matches!((width, height), (1024, 1024) | (1024, 1536) | (1536, 1024)) {
                None
            } else {
                Some("仅支持 1024x1024、1024x1536 或 1536x1024")
            }
        }
        _ => None,
    };
    if let Some(requirement) = requirement {
        return Err(format!(
            "模型 {model} 不支持 {size}：{requirement}。请选择其他预设或填写受支持的自定义尺寸。"
        ));
    }
    Ok(size)
}

pub fn generation_body(model: &str, kind: &str, request: &Value) -> Result<Value, String> {
    let prompt = value_str(request, "prompt").ok_or("请填写生成提示词")?;
    let mut body = json!({"model": model, "input": prompt, "background": true});
    if kind == "music" {
        body["mvVersion"] = json!("chirp-v5-5");
        body["makeInstrumental"] = json!(true);
        body["title"] = json!(value_str(request, "title").unwrap_or("Harvis Music"));
        let tags = value_str(request, "tags").unwrap_or(prompt);
        let mut end = 0;
        let mut utf16_len = 0;
        for (start, character) in tags.char_indices() {
            if utf16_len + character.len_utf16() > 900 {
                break;
            }
            utf16_len += character.len_utf16();
            end = start + character.len_utf8();
        }
        body["tags"] = json!(tags[..end].trim_end());
        body["customMode"] = json!(true);
        body["inputType"] = json!("20");
        body["prompt"] = json!("[Instrumental]");
    } else if kind == "image" {
        let references = request
            .get("referenceUrls")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        if value_str(request, "mode") == Some("image") && references.is_empty() {
            return Err("参考图已失效，请重新添加参考图后生成".into());
        }
        if references.len() > 4
            || references
                .iter()
                .any(|v| v.as_str().and_then(media_url).is_none())
        {
            return Err("参考图地址无效，最多可使用 4 张参考图".into());
        }
        body["images"] = json!(references);
        // Harmony's image Responses route takes an exact top-level WIDTHxHEIGHT.
        body["size"] = json!(image_size(model, request)?);
    }
    if let Some(duration) = request.get("duration") {
        body["duration"] = duration.clone();
    }
    Ok(body)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn image_preset_only_requests_use_the_dedicated_page_dimensions() {
        for (preset, size) in [
            ("television", "1536x864"),
            ("vertical", "864x1536"),
            ("store-poster", "1680x2368"),
            ("phone-fullscreen", "3824x1760"),
        ] {
            let body = generation_body(
                "configured-image-model",
                "image",
                &json!({"prompt":"watch", "canvasPreset":preset}),
            )
            .unwrap();
            assert_eq!(body["size"], size, "{preset}");
        }
    }

    #[test]
    fn image_dimensions_are_sent_exactly_in_the_harmony_responses_body() {
        let body = generation_body(
            "gpt-image-2",
            "image",
            &json!({
                "prompt":"watch", "mode":"image", "canvasPreset":"custom",
                "outputWidth":1184, "outputHeight":832,
                "referenceUrls":["https://cdn.example/ref.png"]
            }),
        )
        .unwrap();
        assert_eq!(
            body,
            json!({
                "model":"gpt-image-2", "input":"watch", "background":true,
                "size":"1184x832", "images":["https://cdn.example/ref.png"]
            })
        );
        let body = generation_body(
            "gpt-image-2",
            "image",
            &json!({"prompt":"watch", "canvasPreset":"vertical", "outputWidth":1024, "outputHeight":1536}),
        )
        .unwrap();
        assert_eq!(body["size"], "1024x1536");
    }

    #[test]
    fn incomplete_invalid_and_unknown_image_sizes_do_not_fall_back() {
        for fields in [
            json!({"canvasPreset":"custom"}),
            json!({"canvasPreset":"vertical", "outputWidth":1024}),
            json!({"outputWidth":"1024", "outputHeight":1024}),
            json!({"outputWidth":null, "outputHeight":1024}),
            json!({"outputWidth":1024.5, "outputHeight":1024}),
            json!({"outputWidth":0, "outputHeight":1024}),
            json!({"outputWidth":8193, "outputHeight":1024}),
            json!({"canvasPreset":"unknown"}),
        ] {
            let mut request = fields.clone();
            request["prompt"] = json!("watch");
            assert!(
                generation_body("gpt-image-2", "image", &request).is_err(),
                "{fields}"
            );
        }
        let body = generation_body("gpt-image-2", "image", &json!({"prompt":"watch"})).unwrap();
        assert_eq!(body["size"], "1024x1024");
    }

    #[test]
    fn gpt_image_two_rejects_unsupported_sizes_without_rounding() {
        for (width, height) in [
            (420, 592),
            (2868, 1320),
            (4000, 1808),
            (3840, 3840),
            (3840, 1024),
            (512, 512),
        ] {
            let error = generation_body(
                "gpt-image-2",
                "image",
                &json!({"prompt":"watch", "canvasPreset":"custom", "outputWidth":width, "outputHeight":height}),
            )
            .unwrap_err();
            assert!(error.contains(&format!("{width}x{height}")), "{error}");
        }
        for (preset, expected) in [("store-poster", "1680x2368"), ("phone-fullscreen", "3824x1760")] {
            let body = generation_body(
                "gpt-image-2.6-sunburst",
                "image",
                &json!({"prompt":"watch", "canvasPreset":preset}),
            ).unwrap();
            assert_eq!(body["size"], expected, "{preset}");
        }
        for (width, height) in [(640, 1024), (3840, 2160), (2160, 3840), (1536, 512)] {
            let body = generation_body(
                "gpt-image-2",
                "image",
                &json!({"prompt":"watch", "outputWidth":width, "outputHeight":height}),
            )
            .unwrap();
            assert_eq!(body["size"], format!("{width}x{height}"));
        }
    }

    #[test]
    fn music_tags_stay_within_gateway_limit_without_losing_full_prompt() {
        let prompt = format!("{}final refrain", "cinematic orchestral ".repeat(80));
        let body = generation_body("suno_music", "music", &json!({"prompt":prompt})).unwrap();
        assert_eq!(body["input"], prompt);
        assert!(body["tags"].as_str().unwrap().encode_utf16().count() <= 900);
        assert_eq!(body["makeInstrumental"], true);
    }

    #[test]
    fn music_uses_explicit_short_tags_when_prompt_is_long() {
        let prompt = format!("{}outro", "full arrangement ".repeat(100));
        let body = generation_body(
            "suno_music",
            "music",
            &json!({
                "prompt":prompt,
                "tags":"cinematic, orchestral, no vocals"
            }),
        )
        .unwrap();
        assert_eq!(body["input"], prompt);
        assert_eq!(body["tags"], "cinematic, orchestral, no vocals");
    }

    #[test]
    fn music_tags_count_utf16_units_like_the_gateway() {
        let prompt = "🎼".repeat(600);
        let body = generation_body("suno_music", "music", &json!({"prompt":prompt})).unwrap();
        assert_eq!(body["input"], prompt);
        assert!(body["tags"].as_str().unwrap().encode_utf16().count() <= 900);
    }

    #[test]
    fn progress_is_nullable_until_the_provider_reports_it() {
        assert_eq!(
            task_result(&json!({"status":"queued"}), "image", "resp_1")["progress"],
            Value::Null
        );
        assert_eq!(
            task_result(
                &json!({"status":"in_progress","progress":0.42}),
                "image",
                "resp_1"
            )["progress"],
            42
        );
        assert_eq!(
            task_result(
                &json!({"status":"in_progress","progress":65}),
                "image",
                "resp_1"
            )["progress"],
            65
        );
    }

    #[test]
    fn progress_uses_valid_reported_values_and_their_units() {
        for (payload, expected) in [
            (json!({"progress":" 45% "}), json!(45)),
            (json!({"progress":"0.5%"}), json!(1)),
            (json!({"progressPercent":0.5}), json!(1)),
            (json!({"percent_complete":" 45 "}), json!(45)),
            (json!({"data":{"data":{"progress":"0.42"}}}), json!(42)),
            (
                json!({"progress":"NaN","data":{"progress_percent":"52%"}}),
                json!(52),
            ),
            (json!({"progress":-1,"percentComplete":37}), json!(37)),
            (json!({"progress":0,"data":{"progress":70}}), json!(0)),
            (json!({"progress":1}), json!(1)),
            (json!({"progress":100}), json!(100)),
            (json!({"data":{"progress":"127%"}}), json!(100)),
            (json!({"progress":99.75}), json!(100)),
            (
                json!({"progress":-1,"data":{"progress":"Infinity"}}),
                Value::Null,
            ),
            (
                json!({"progress":"queued","data":{"progress":null}}),
                Value::Null,
            ),
        ] {
            let result = task_result(&payload, "image", "resp_1");
            assert_eq!(result["progress"], expected, "{payload}");
        }
    }

    #[test]
    fn completed_status_does_not_synthesize_a_gateway_percentage() {
        let result = task_result(
            &json!({"status":"completed","image_url":"https://cdn.example/watch.png"}),
            "image",
            "resp_1",
        );
        assert_eq!(result["status"], "succeeded");
        assert_eq!(result["progress"], Value::Null);
    }

    #[test]
    fn completed_media_is_extracted_without_confusing_image_and_audio() {
        let response = json!({"status":"completed","output":[{"content":[{"type":"output_text","text":r#"<audio controls src="https://cdn.example/a.m4a?a=1&amp;b=2"></audio>"#}]}]});
        assert_eq!(
            extract_media(&response, "music").unwrap(),
            "https://cdn.example/a.m4a?a=1&b=2"
        );
        assert!(extract_media(&response, "image").is_none());
        assert_eq!(
            task_result(&response, "music", "resp_1")["status"],
            "succeeded"
        );
        assert_eq!(
            task_result(&response, "image", "resp_1")["status"],
            "failed"
        );
    }
    #[test]
    fn resolves_gateway_task_id_and_parses_numeric_string_progress() {
        assert_eq!(
            task_progress_id(
                &json!({"metadata":{"task_id":"task_PykL6mZ23QT5"}}),
                "resp_other"
            )
            .as_deref(),
            Some("task_PykL6mZ23QT5")
        );
        assert_eq!(
            task_progress_id(&json!({}), "resp_PykL6mZ23QT5").as_deref(),
            Some("task_PykL6mZ23QT5")
        );
        assert_eq!(task_progress_id(&json!({}), "bad_id"), None);
        assert_eq!(reported_progress(&json!({"progress":"66"})), Some(66));
        assert_eq!(reported_progress(&json!({"progress":100})), Some(100));
    }
}
