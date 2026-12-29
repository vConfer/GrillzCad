import multiprocessing

from backend.desktop import main

if __name__ == "__main__":
    multiprocessing.freeze_support()
    main()
