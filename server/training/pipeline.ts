import type {
  DatasetFormat,
  JsonlValidationResult,
  TrainingConfig,
  TrainingSample,
} from '../../src/shared/types.ts';

export function exportSamplesToJsonl(
  samples: TrainingSample[],
  format: DatasetFormat
): string {
  return samples
    .map((s) => {
      if (format === 'alpaca') {
        return JSON.stringify({
          instruction: s.instruction,
          input: '',
          output: s.response,
          system: s.system,
          domain: s.domain,
        });
      }
      if (format === 'sharegpt') {
        return JSON.stringify({
          conversations: [
            { from: 'system', value: s.system },
            { from: 'human', value: s.instruction },
            { from: 'gpt', value: s.response },
          ],
          domain: s.domain,
        });
      }
      // Default: ChatML messages schema
      return JSON.stringify({
        messages: [
          { role: 'system', content: s.system },
          { role: 'user', content: s.instruction },
          { role: 'assistant', content: s.response },
        ],
        metadata: { domain: s.domain, verified: s.verified },
      });
    })
    .join('\n');
}

export function validateJsonlText(
  rawText: string,
  expectedFormat: DatasetFormat
): JsonlValidationResult {
  const lines = rawText.split(/\r?\n/);
  const issues: JsonlValidationResult['issues'] = [];
  let totalLines = 0;
  let validSamples = 0;

  lines.forEach((line, idx) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    totalLines++;
    const lineNum = idx + 1;

    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      issues.push({
        line: lineNum,
        message: `Invalid JSON: ${err instanceof Error ? err.message : 'parse error'}`,
      });
      return;
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      issues.push({ line: lineNum, message: 'Each line must be a JSON object.' });
      return;
    }

    const obj = parsed as Record<string, unknown>;

    if (expectedFormat === 'chatml') {
      if (!Array.isArray(obj.messages) || obj.messages.length < 2) {
        issues.push({
          line: lineNum,
          message: 'ChatML requires a `messages` array with at least user and assistant turns.',
        });
        return;
      }
      const badMsg = obj.messages.some(
        (m) =>
          !m ||
          typeof m !== 'object' ||
          typeof (m as Record<string, unknown>).role !== 'string' ||
          typeof (m as Record<string, unknown>).content !== 'string'
      );
      if (badMsg) {
        issues.push({
          line: lineNum,
          message: 'Every item in `messages` must include string `role` and `content`.',
        });
        return;
      }
      validSamples++;
    } else if (expectedFormat === 'alpaca') {
      if (typeof obj.instruction !== 'string' || !obj.instruction.trim()) {
        issues.push({ line: lineNum, message: 'Alpaca requires a non-empty string `instruction`.' });
        return;
      }
      if (typeof obj.output !== 'string' || !obj.output.trim()) {
        issues.push({ line: lineNum, message: 'Alpaca requires a non-empty string `output`.' });
        return;
      }
      validSamples++;
    } else if (expectedFormat === 'sharegpt') {
      if (!Array.isArray(obj.conversations) || obj.conversations.length < 2) {
        issues.push({
          line: lineNum,
          message: 'ShareGPT requires a `conversations` array with at least 2 turns.',
        });
        return;
      }
      const badTurn = obj.conversations.some(
        (c) =>
          !c ||
          typeof c !== 'object' ||
          typeof (c as Record<string, unknown>).from !== 'string' ||
          typeof (c as Record<string, unknown>).value !== 'string'
      );
      if (badTurn) {
        issues.push({
          line: lineNum,
          message: 'Each item in `conversations` must include string `from` and `value`.',
        });
        return;
      }
      validSamples++;
    }
  });

  return {
    valid: totalLines > 0 && issues.length === 0,
    totalLines,
    validSamples,
    issues: issues.slice(0, 50),
  };
}

export function generatePeftTrainingScript(config: TrainingConfig): string {
  const safeBase = JSON.stringify(config.baseModel);
  const safeRun = JSON.stringify(config.runName);
  const use4Bit = config.quantization === '4bit-nf4';
  const use8Bit = config.quantization === '8bit';

  return `"""
CBBOSS AI — Independent Fine-Tuning Script (PyTorch + Transformers + PEFT + TRL)
Run this script on your own CUDA GPU workstation or rented GPU node.
Install dependencies:
  pip install torch transformers datasets peft trl bitsandbytes accelerate
"""

from datasets import load_dataset
import torch
from transformers import AutoModelForCausalLM, AutoTokenizer${use4Bit || use8Bit ? ', BitsAndBytesConfig' : ''}
from peft import LoraConfig
from trl import SFTConfig, SFTTrainer

BASE_MODEL = ${safeBase}
RUN_NAME = ${safeRun}
DATASET_PATH = "./cbboss_dataset.jsonl"
OUTPUT_DIR = f"./checkpoints/{RUN_NAME}"

def main():
    tokenizer = AutoTokenizer.from_pretrained(BASE_MODEL, trust_remote_code=False)
    if tokenizer.pad_token is None:
        tokenizer.pad_token = tokenizer.eos_token

    ${
      use4Bit
        ? `quant_config = BitsAndBytesConfig(
        load_in_4bit=True,
        bnb_4bit_quant_type="nf4",
        bnb_4bit_compute_dtype=torch.bfloat16,
        bnb_4bit_use_double_quant=True,
    )
    model = AutoModelForCausalLM.from_pretrained(
        BASE_MODEL,
        quantization_config=quant_config,
        device_map="auto",
    )`
        : use8Bit
          ? `quant_config = BitsAndBytesConfig(load_in_8bit=True)
    model = AutoModelForCausalLM.from_pretrained(
        BASE_MODEL,
        quantization_config=quant_config,
        device_map="auto",
    )`
          : `model = AutoModelForCausalLM.from_pretrained(
        BASE_MODEL,
        torch_dtype=torch.bfloat16,
        device_map="auto",
    )`
    }

    dataset = load_dataset("json", data_files=DATASET_PATH, split="train")
    split = dataset.train_test_split(test_size=0.05, seed=42) if len(dataset) >= 20 else None
    train_ds = split["train"] if split else dataset
    eval_ds = split["test"] if split else None

    peft_config = ${
      config.method === 'full'
        ? 'None  # Full parameter fine-tuning selected'
        : `LoraConfig(
        r=${config.loraR},
        lora_alpha=${config.loraAlpha},
        lora_dropout=${config.loraDropout},
        bias="none",
        task_type="CAUSAL_LM",
        target_modules=[
            "q_proj", "k_proj", "v_proj", "o_proj",
            "gate_proj", "up_proj", "down_proj",
        ],
    )`
    }

    training_args = SFTConfig(
        output_dir=OUTPUT_DIR,
        num_train_epochs=${config.epochs},
        per_device_train_batch_size=${config.batchSize},
        gradient_accumulation_steps=${config.gradientAccumulation},
        learning_rate=${config.learningRate},
        max_seq_length=${config.maxSeqLength},
        bf16=True,
        logging_steps=10,
        save_strategy="epoch",
        eval_strategy="epoch" if eval_ds is not None else "no",
        lr_scheduler_type="cosine",
        warmup_ratio=0.05,
        report_to="none",
    )

    trainer = SFTTrainer(
        model=model,
        args=training_args,
        train_dataset=train_ds,
        eval_dataset=eval_ds,
        processing_class=tokenizer,
        peft_config=peft_config,
    )

    trainer.train()
    trainer.save_model(OUTPUT_DIR)
    tokenizer.save_pretrained(OUTPUT_DIR)
    print(f"Saved CBBOSS AI checkpoint to {OUTPUT_DIR}")

if __name__ == "__main__":
    main()
`;
}

export function generateAxolotlYaml(config: TrainingConfig): string {
  return `# CBBOSS AI — Axolotl Fine-Tuning Blueprint
# Usage: accelerate launch -m axolotl.cli.train axolotl_cbboss.yaml

base_model: ${config.baseModel}
model_type: AutoModelForCausalLM
tokenizer_type: AutoTokenizer

load_in_4bit: ${config.quantization === '4bit-nf4'}
load_in_8bit: ${config.quantization === '8bit'}
bf16: auto

datasets:
  - path: ./cbboss_dataset.jsonl
    type: ${config.datasetFormat === 'alpaca' ? 'alpaca' : 'chat_template'}

output_dir: ./checkpoints/${config.runName}
sequence_len: ${config.maxSeqLength}
sample_packing: true
eval_sample_packing: false

${
  config.method === 'full'
    ? 'adapter: null'
    : `adapter: ${config.method}
lora_r: ${config.loraR}
lora_alpha: ${config.loraAlpha}
lora_dropout: ${config.loraDropout}
lora_target_linear: true`
}

gradient_accumulation_steps: ${config.gradientAccumulation}
micro_batch_size: ${config.batchSize}
num_epochs: ${config.epochs}
optimizer: adamw_bnb_8bit
lr_scheduler: cosine
learning_rate: ${config.learningRate}
warmup_ratio: 0.05
logging_steps: 10
saves_per_epoch: 1
`;
}

export function generateCustomServerBlueprint(modelName: string): string {
  return `"""
CBBOSS AI — Native Model Server Blueprint (FastAPI + Transformers)
Connect this server in CBBOSS AI -> Engine & Models -> Custom CBBOSS Server
Default endpoint: http://127.0.0.1:9000
"""

import json
import threading
from fastapi import FastAPI
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
import torch
from transformers import AutoModelForCausalLM, AutoTokenizer, TextIteratorStreamer

MODEL_PATH = ${JSON.stringify(modelName || './checkpoints/cbboss-ai-v0.1-lora')}

app = FastAPI(title="CBBOSS AI Native Inference Server")

tokenizer = AutoTokenizer.from_pretrained(MODEL_PATH)
model = AutoModelForCausalLM.from_pretrained(
    MODEL_PATH,
    torch_dtype=torch.bfloat16,
    device_map="auto",
)

class Message(BaseModel):
    role: str
    content: str

class InferRequest(BaseModel):
    model: str = "cbboss-default"
    messages: list[Message]
    max_context_tokens: int = 4096
    stream: bool = True

@app.get("/health")
def health():
    return {"status": "ok", "models": [MODEL_PATH]}

@app.post("/v1/infer")
def infer(req: InferRequest):
    prompt = tokenizer.apply_chat_template(
        [m.model_dump() for m in req.messages],
        tokenize=False,
        add_generation_prompt=True,
    )
    inputs = tokenizer(prompt, return_tensors="pt").to(model.device)
    streamer = TextIteratorStreamer(tokenizer, skip_prompt=True, skip_special_tokens=True)

    generation_kwargs = dict(
        **inputs,
        streamer=streamer,
        max_new_tokens=1024,
        do_sample=True,
        temperature=0.6,
    )
    thread = threading.Thread(target=model.generate, kwargs=generation_kwargs)
    thread.start()

    def event_stream():
        for token in streamer:
            yield f"data: {json.dumps({'token': token})}\\n\\n"
        yield "data: [DONE]\\n\\n"

    return StreamingResponse(event_stream(), media_type="text/event-stream")
`;
}
