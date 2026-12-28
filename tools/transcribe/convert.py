"""OpenAI 版の Whisper large-v3 を、CPU で速く動く CTranslate2（int8）形式に変換する。setup.sh から呼ぶ。"""
import sys

import ctranslate2
import torch
from transformers import WhisperConfig, WhisperForConditionalGeneration

# 上から順に置き換える（順番に意味がある）
RENAMES = [
    ("blocks", "layers"), ("mlp.0", "fc1"), ("mlp.2", "fc2"), ("mlp_ln", "final_layer_norm"),
    (".attn.query", ".self_attn.q_proj"), (".attn.key", ".self_attn.k_proj"),
    (".attn.value", ".self_attn.v_proj"), (".attn_ln", ".self_attn_layer_norm"),
    (".attn.out", ".self_attn.out_proj"),
    (".cross_attn.query", ".encoder_attn.q_proj"), (".cross_attn.key", ".encoder_attn.k_proj"),
    (".cross_attn.value", ".encoder_attn.v_proj"), (".cross_attn_ln", ".encoder_attn_layer_norm"),
    (".cross_attn.out", ".encoder_attn.out_proj"),
    ("decoder.ln.", "decoder.layer_norm."), ("encoder.ln_post.", "encoder.layer_norm."),
    ("token_embedding", "embed_tokens"),
    ("encoder.positional_embedding", "encoder.embed_positions.weight"),
    ("decoder.positional_embedding", "decoder.embed_positions.weight"),
]


def rename(key):
    for old, new in RENAMES:
        key = key.replace(old, new)
    return key


home = sys.argv[1]
state = torch.load(f"{home}/large-v3.pt", map_location="cpu", weights_only=True)["model_state_dict"]
model = WhisperForConditionalGeneration(WhisperConfig.from_pretrained(f"{home}/hf")).half()
model.model.load_state_dict({rename(k): v for k, v in state.items()}, strict=True)
model.proj_out.weight = model.model.decoder.embed_tokens.weight
model.save_pretrained(f"{home}/hf")
ctranslate2.converters.TransformersConverter(
    f"{home}/hf", copy_files=["tokenizer.json", "preprocessor_config.json"]
).convert(f"{home}/model", quantization="int8", force=True)
