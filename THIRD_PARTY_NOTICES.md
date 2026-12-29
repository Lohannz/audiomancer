# Third-party code and models

This project uses the following free/open-source works, each under its own license:

- **Demucs** (Meta / facebookresearch/demucs) — MIT. Used as the source-separation model
  (htdemucs_6s) for the 6 instrument stems.
- **ChordWave** (github.com/ichinaski/chordwave) — MIT. The files `src/ml/fft.ts` and
  `src/ml/demucsDsp.ts` are vendored from it (STFT/iSTFT DSP for the ONNX model, plus
  FFT/resampling helpers), and its Hugging Face mirror of the ONNX model is used at
  runtime: `ichinaski/chordwave-models` (`onnx/htdemucs_6s_fp32.onnx`).
- **ONNX Runtime Web** (Microsoft) — MIT. Runs the model in a Web Worker with WebGPU.
  The WASM runtime files in `public/ort/` are copied from the npm package.
- **Model weights** are not redistributed in this repository; they are downloaded
  once by the user's browser from Hugging Face and cached locally.
